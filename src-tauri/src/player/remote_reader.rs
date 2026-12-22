// 远程 WebDAV Range 流式读取器统一在共享 core（xianyu_core::player::remote_reader）。
// 桌面端仅注入 netproxy 系统代理阻塞客户端 builder，保留原有公开路径。

use crate::remote::cache::RemoteStreamSource;

pub(crate) struct RemoteRangeReader(xianyu_core::player::remote_reader::RemoteRangeReader);

impl RemoteRangeReader {
    pub(crate) fn new(origin_source: RemoteStreamSource) -> Result<Self, String> {
        xianyu_core::player::remote_reader::RemoteRangeReader::new_with_builder(
            origin_source,
            crate::netproxy::blocking_client_builder(),
        )
        .map(Self)
        .map_err(|error| error.to_string())
    }
}

impl std::io::Read for RemoteRangeReader {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.0.read(buf)
    }
}

impl std::io::Seek for RemoteRangeReader {
    fn seek(&mut self, pos: std::io::SeekFrom) -> std::io::Result<u64> {
        self.0.seek(pos)
    }
}
