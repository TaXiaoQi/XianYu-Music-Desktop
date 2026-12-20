import { computed, onUnmounted, ref, type Ref } from "vue";

// 双栏互斥展开：pending 驱动过渡类名，360ms 后落定写入 active
interface StretchBox {
    active: Ref<boolean>;
    pending: Ref<boolean | null>;
    cancel: () => void;
    quiet: () => void;
    toggle: (evictNeighbor: () => void) => void;
}

const createStretchBox = (): StretchBox => {
    const active = ref(false);
    const pending = ref<boolean | null>(null);
    let settleTimer: number | null = null;

    const cancel = () => {
        if (settleTimer !== null) {
            window.clearTimeout(settleTimer);
            settleTimer = null;
        }
    };

    const quiet = () => {
        cancel();
        active.value = false;
        pending.value = null;
    };

    const toggle = (evictNeighbor: () => void) => {
        cancel();
        const next = !active.value;
        pending.value = next;

        // 展开本栏时立即收起对侧
        if (next) {
            evictNeighbor();
        }

        settleTimer = window.setTimeout(() => {
            active.value = pending.value === true;
            pending.value = null;
            settleTimer = null;
        }, 360);
    };

    return { active, pending, cancel, quiet, toggle };
};

interface UseSongInfoStretchPanesOptions {
    /** 退场动画进行中时舞台叠加缩小/淡出类名 */
    isOverlayLeaving: () => boolean;
}

/** 详情/歌词双栏的互斥展开状态与舞台过渡类名。 */
export function useSongInfoStretchPanes(options: UseSongInfoStretchPanesOptions) {
    const { isOverlayLeaving } = options;

    const infoPaneStretch = createStretchBox();
    const lyricsPaneStretch = createStretchBox();
    const enlargeInfoPane = () =>
        infoPaneStretch.toggle(() => lyricsPaneStretch.quiet());
    const enlargeLyricsPane = () =>
        lyricsPaneStretch.toggle(() => infoPaneStretch.quiet());

    const infoStretchPreview = computed(
        () => infoPaneStretch.pending.value ?? infoPaneStretch.active.value,
    );
    const lyricsStretchPreview = computed(
        () => lyricsPaneStretch.pending.value ?? lyricsPaneStretch.active.value,
    );

    // 舞台容器的过渡状态类（展开/收起进行中 vs 稳态）
    const stageStateClass = computed(() => {
        const classes: string[] = [];

        if (isOverlayLeaving()) {
            classes.push("scale-95", "opacity-0", "translate-y-4");
        } else {
            classes.push("scale-100", "opacity-100", "-translate-y-3");
        }

        if (infoPaneStretch.active.value)
            classes.push("song-info-stage--song-expanded");
        if (lyricsPaneStretch.active.value)
            classes.push("song-info-stage--lyrics-expanded");
        if (infoPaneStretch.pending.value === true)
            classes.push("song-info-stage--song-expanding");
        if (infoPaneStretch.pending.value === false)
            classes.push("song-info-stage--song-collapsing");
        if (lyricsPaneStretch.pending.value === true)
            classes.push("song-info-stage--lyrics-expanding");
        if (lyricsPaneStretch.pending.value === false)
            classes.push("song-info-stage--lyrics-collapsing");

        return classes;
    });

    onUnmounted(() => {
        infoPaneStretch.cancel();
        lyricsPaneStretch.cancel();
    });

    return {
        infoPaneStretch,
        lyricsPaneStretch,
        enlargeInfoPane,
        enlargeLyricsPane,
        infoStretchPreview,
        lyricsStretchPreview,
        stageStateClass,
    };
}
