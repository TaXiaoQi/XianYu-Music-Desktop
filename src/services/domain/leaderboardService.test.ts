import { beforeEach, describe, expect, it, vi } from "vitest";

const { signedRequestMock, getCiyuanxiIdMock, tauriInvokeMock } = vi.hoisted(() => ({
    signedRequestMock: vi.fn(),
    getCiyuanxiIdMock: vi.fn(),
    tauriInvokeMock: vi.fn(),
}));

vi.mock("../auth/authService", () => ({ signedRequest: signedRequestMock }));
vi.mock("./playlistSync", () => ({ getCiyuanxiId: getCiyuanxiIdMock }));
// 归一化已抽到统一后端（xianyu_core::leaderboard，经 Tauri 命令调用）：
// 单测环境用等价 JS 镜像模拟（与 core 单测覆盖同一语义）
vi.mock("../../services/tauri/invoke", () => ({ tauriInvoke: tauriInvokeMock }));

const normalize = (payload: unknown, viewer: string | null) => {
    const p = payload as {
        leaderboard?: Array<Record<string, unknown>>;
        me?: Record<string, unknown> | null;
        total_users?: number;
        period?: string;
    };
    const hasViewer = !!viewer;
    const norm = (e: Record<string, unknown>) => ({
        ...e,
        nickname: (e.nickname as string) || (e.username as string),
        is_me:
            hasViewer && (e.is_me as boolean) &&
            (!(e.ciyuanxi_id as string) || e.ciyuanxi_id === viewer),
    });
    return JSON.stringify({
        leaderboard: (p.leaderboard ?? []).map(norm),
        me: hasViewer && p.me ? norm(p.me) : null,
        total_users: p.total_users ?? (p.leaderboard?.length ?? 0),
        period: p.period ?? "total",
    });
};

import { fetchLeaderboard } from "./leaderboardService";

describe("fetchLeaderboard", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        tauriInvokeMock.mockImplementation(
            (_cmd: string, args: { payloadJson: string; viewerCiyuanxiId: string | null }) =>
                Promise.resolve(normalize(JSON.parse(args.payloadJson), args.viewerCiyuanxiId)),
        );
        signedRequestMock.mockResolvedValue({
            leaderboard: [
                {
                    rank: 1,
                    username: "listener",
                    nickname: "Listener",
                    avatar: "",
                    duration: 3600,
                    is_me: false,
                },
            ],
            me: null,
            total_users: 1,
        });
    });

    it("loads the public ranking without a logged-in user", async () => {
        getCiyuanxiIdMock.mockReturnValue(null);

        const result = await fetchLeaderboard(50);

        expect(signedRequestMock).toHaveBeenCalledTimes(1);
        expect(signedRequestMock).toHaveBeenCalledWith(
            "get_leaderboard",
            { limit: 50, period: "total" },
            expect.any(Object),
        );
        expect(result.leaderboard).toHaveLength(1);
        expect(result.me).toBeNull();
    });
});
