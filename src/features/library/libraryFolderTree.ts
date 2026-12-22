import { open } from '@tauri-apps/plugin-dialog';
import { toEnglishWhenEnglish } from '../../i18n';
import { storeToRefs } from 'pinia';

import { useLibraryStore } from '../../stores/library';
import { buildCloudTreeNodes, isCloudFolderPath, listCloudFolderChildren } from './cloudFolderTree';
import { libraryApi } from '../../services/tauri/libraryApi';
import type { FolderNode } from '../../types';
import { normalizePath } from '../../utils/path';
import { errorText } from '../../services/tauri/invoke';

interface CreateLibraryFolderTreeDeps {
  addLibraryFolderPath: (path: string) => Promise<void>;
  removeLibraryFolderPath: (path: string) => Promise<void>;
  showToast: (message: string, type: 'success' | 'info' | 'error') => void;
}

const isSameOrAncestorPath = (ancestorPath: string, targetPath: string) => {
  const normalizedAncestor = normalizePath(ancestorPath);
  const normalizedTarget = normalizePath(targetPath);
  return (
    normalizedTarget === normalizedAncestor ||
    normalizedTarget.startsWith(`${normalizedAncestor}/`)
  );
};

const collectExpandedPaths = (nodes: FolderNode[], expanded = new Set<string>()) => {
  for (const node of nodes) {
    if (node.is_expanded) {
      expanded.add(node.path);
    }

    if (node.children.length > 0) {
      collectExpandedPaths(node.children, expanded);
    }
  }

  return expanded;
};

const findNode = (nodes: FolderNode[], targetPath: string): FolderNode | null => {
  for (const node of nodes) {
    if (node.path === targetPath) {
      return node;
    }

    if (node.children.length > 0) {
      const childNode = findNode(node.children, targetPath);
      if (childNode) {
        return childNode;
      }
    }
  }

  return null;
};

const findOwningRoot = (nodes: FolderNode[], targetPath: string) => {
  const exactMatch = nodes.find(node => node.path === targetPath);
  if (exactMatch) {
    return exactMatch;
  }

  return nodes.find(node => isSameOrAncestorPath(node.path, targetPath)) ?? null;
};

const sortPathsByDepth = (paths: Iterable<string>) =>
  [...paths].sort((left, right) => normalizePath(left).length - normalizePath(right).length);

const createNodeMap = (nodes: FolderNode[], map = new Map<string, FolderNode>()) => {
  for (const node of nodes) {
    map.set(node.path, node);
    if (node.children.length > 0) {
      createNodeMap(node.children, map);
    }
  }

  return map;
};

export const createLibraryFolderTree = ({
  addLibraryFolderPath,
  removeLibraryFolderPath,
  showToast,
}: CreateLibraryFolderTreeDeps) => {
  const libraryStore = useLibraryStore();
  const { folderTree } = storeToRefs(libraryStore);

  const resolveFolderNode = (target: string | FolderNode) =>
    typeof target === 'string' ? findNode(folderTree.value, target) : target;

  const ensureFolderChildrenLoaded = async (target: string | FolderNode) => {
    const targetNode = resolveFolderNode(target);
    if (!targetNode) {
      return null;
    }

    // 网盘目录分支：子目录走 provider.listDir 懒加载，不查本地后端
    if (
      targetNode.cloudProviderId &&
      targetNode.cloudAccountId &&
      targetNode.cloudDirPath &&
      !targetNode.children_loaded
    ) {
      if (targetNode.is_loading) {
        return targetNode;
      }

      targetNode.is_loading = true;
      try {
        targetNode.children = await listCloudFolderChildren(targetNode);
        targetNode.children_loaded = true;
      } catch (e) {
        // 凭据过期/网络失败：不冒泡到全局错误弹窗，节点保持未加载可重试
        console.warn('[cloud-tree] 目录加载失败:', e);
      } finally {
        targetNode.is_loading = false;
      }

      return targetNode;
    }

    if (targetNode.children_loaded || targetNode.child_count === 0) {
      return targetNode;
    }

    if (targetNode.is_loading) {
      return targetNode;
    }

    targetNode.is_loading = true;
    try {
      const previousChildren = createNodeMap(targetNode.children);
      const children = await libraryApi.getFolderChildren(targetNode.path);
      targetNode.children = children.map(child => {
        const previousChild = previousChildren.get(child.path);
        return previousChild ? { ...child, is_expanded: previousChild.is_expanded } : child;
      });
      targetNode.children_loaded = true;
    } finally {
      targetNode.is_loading = false;
    }

    return targetNode;
  };

  const expandFolderPath = async (targetPath: string) => {
    const rootNode = findOwningRoot(folderTree.value, targetPath);
    if (!rootNode) {
      return false;
    }

    if (rootNode.path === targetPath) {
      if (rootNode.child_count > 0) {
        await ensureFolderChildrenLoaded(rootNode);
      }
      rootNode.is_expanded = true;
      return true;
    }

    let currentNode = rootNode;

    while (currentNode.path !== targetPath) {
      if (!currentNode.children_loaded && currentNode.child_count > 0) {
        const loadedNode = await ensureFolderChildrenLoaded(currentNode);
        if (!loadedNode) {
          return false;
        }
        currentNode = loadedNode;
      }

      const nextNode = currentNode.children.find(child => isSameOrAncestorPath(child.path, targetPath));
      if (!nextNode) {
        return false;
      }

      currentNode.is_expanded = true;
      currentNode = nextNode;
    }

    if (currentNode.child_count > 0) {
      await ensureFolderChildrenLoaded(currentNode);
    }

    currentNode.is_expanded = true;
    return true;
  };

  const toggleFolderNode = async (target: string | FolderNode) => {
    const targetNode = resolveFolderNode(target);
    if (!targetNode) {
      return;
    }

    if (targetNode.is_expanded) {
      targetNode.is_expanded = false;
      return;
    }

    // 网盘目录依赖哨兵 child_count 触发展开加载
    if (targetNode.child_count > 0 || isCloudFolderPath(targetNode.path)) {
      await ensureFolderChildrenLoaded(targetNode);
    }

    targetNode.is_expanded = true;
  };

  const fetchFolderTree = async () => {
    try {
      const expandedPaths = collectExpandedPaths(folderTree.value);
      // 网盘虚拟根排最前，本地树来自后端
      const [remoteTree, cloudNodes] = await Promise.all([
        libraryApi.getLibraryHierarchy(),
        buildCloudTreeNodes(),
      ]);
      folderTree.value = [...cloudNodes, ...remoteTree];

      for (const path of sortPathsByDepth(expandedPaths)) {
        await expandFolderPath(path);
      }
    } catch (error) {
      console.error('Failed to fetch library folder tree:', error);
    }
  };

  const createFolder = async (parentPath: string, folderName: string) =>
    libraryApi.createFolder(parentPath, folderName);

  const addFolderTreeFolderLinked = async (
    path: string,
    options: { showToast?: boolean } = {},
  ) => {
    const { showToast: shouldShowToast = true } = options;
    await addLibraryFolderPath(path);

    if (shouldShowToast) {
      showToast('已将文件夹添加到音乐库', 'success');
    }
  };

  const removeFolderTreeFolderLinked = async (
    path: string,
    options: { showToast?: boolean } = {},
  ) => {
    const { showToast: shouldShowToast = true } = options;
    await removeLibraryFolderPath(path);

    if (shouldShowToast) {
      showToast('已从音乐库移除文件夹', 'success');
    }
  };

  const addFolderTreeFolder = async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: toEnglishWhenEnglish('选择要添加到音乐库的文件夹'),
      });

      if (!selected || typeof selected !== 'string') {
        return;
      }

      await addLibraryFolderPath(selected);
      showToast('已将文件夹添加到音乐库', 'success');
    } catch (error) {
      console.error('Failed to add library folder from folder tree:', error);
      showToast(`添加失败: ${errorText(error)}`, 'error');
    }
  };

  const removeFolderTreeFolder = async (path: string) => {
    try {
      await removeLibraryFolderPath(path);
      showToast('已从音乐库移除文件夹', 'success');
    } catch (error) {
      console.error('Failed to remove library folder from folder tree:', error);
    }
  };

  return {
    fetchFolderTree,
    createFolder,
    addFolderTreeFolder,
    removeFolderTreeFolder,
    addFolderTreeFolderLinked,
    removeFolderTreeFolderLinked,
    ensureFolderChildrenLoaded,
    toggleFolderNode,
    expandFolderPath,
  };
};
