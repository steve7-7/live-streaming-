import { useState } from "react";
import { Link } from "react-router-dom";
import Avatar from "../components/Avatar";
import EditProfileModal from "../components/EditProfileModal";
import { Icon } from "../components/Icons";
import {
  useAdminPayouts,
  useAdminReports,
  useFollowers,
  useProfileStats,
  useSession,
  useStreams,
  useWallet,
} from "../hooks/useData";
import { useAuth } from "../auth/AuthContext";
import {
  useRequestPayout,
  useTopupWallet,
  useUpdateAdminPayout,
  useUpdateAdminReport,
} from "../hooks/useSocialMutations";

export default function Profile({
  dark,
  onToggleDark,
  onOpenSettings,
}: {
  dark: boolean;
  onToggleDark: () => void;
  onOpenSettings: () => void;
}) {
  const { updateProfile } = useAuth();
  const [editOpen, setEditOpen] = useState(false);
  const [walletMessage, setWalletMessage] = useState("");
  const { data: session } = useSession();
  const { data: streams = [] } = useStreams();
  const { data: followers = [] } = useFollowers();
  const { data: profileStats } = useProfileStats();
  const { data: wallet } = useWallet();
  const isAdmin = session?.role === "admin";
  const { data: moderationReports = [] } = useAdminReports("open", Boolean(isAdmin));
  const { data: adminPayouts = [] } = useAdminPayouts("pending", Boolean(isAdmin));
  const updateReport = useUpdateAdminReport();
  const topupWallet = useTopupWallet();
  const requestPayout = useRequestPayout();
  const updatePayout = useUpdateAdminPayout();
  if (!session) return <div className="shimmer min-h-96" aria-label="Loading profile" />;

  const stats = [
    { label: "Followers", value: (profileStats?.followers ?? session.followers).toLocaleString() },
    { label: "Following", value: (profileStats?.following ?? 0).toLocaleString() },
    { label: "Streams", value: (profileStats?.streams ?? 0).toLocaleString() },
  ];
  const myStreams = streams.filter((stream) => stream.host.id === session.id).slice(0, 4);
  const visibleStreams = myStreams.length ? myStreams : streams.slice(0, 4);
  const handleTopup = async () => {
    const result = await topupWallet.mutateAsync("starter");
    setWalletMessage(
      result?.checkoutUrl ? "Checkout link created." : "Wallet topped up with ◈ 500."
    );
  };
  const handlePayout = async () => {
    await requestPayout.mutateAsync({ amount: 250, note: "Creator payout request" });
    setWalletMessage("Payout request submitted for review.");
  };

  return (
    <div className="mx-auto max-w-3xl px-4 pb-28 pt-4 md:pb-8">
      <div className="overflow-hidden rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="h-32 bg-gradient-to-r from-violet-500 via-fuchsia-500 to-pink-500" />
        <div className="px-6 pb-6">
          <div className="-mt-12 flex items-end justify-between">
            <div className="rounded-full border-4 border-white dark:border-slate-900">
              <Avatar user={session} size="xl" showStatus />
            </div>
            <div className="flex gap-2">
              <button
                onClick={onToggleDark}
                className="rounded-full border border-slate-200 dark:border-slate-700 p-2.5 text-slate-600 dark:text-slate-300 transition hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                {dark ? <Icon.Sun className="h-5 w-5" /> : <Icon.Moon className="h-5 w-5" />}
              </button>
              <button
                onClick={onOpenSettings}
                className="rounded-full border border-slate-200 dark:border-slate-700 p-2.5 text-slate-600 dark:text-slate-300 transition hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Icon.Settings className="h-5 w-5" />
              </button>
            </div>
          </div>
          <h1 className="mt-3 text-2xl font-bold text-slate-800 dark:text-white">{session.name}</h1>
          <p className="text-slate-500">{session.handle}</p>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
            🎥 Content creator · Live most evenings · Gaming, music & tech ✨
          </p>
          <div className="mt-4 grid grid-cols-3 gap-2">
            {stats.map((s) => (
              <div
                key={s.label}
                className="rounded-2xl bg-slate-50 dark:bg-slate-800 p-3 text-center"
              >
                <p className="text-xl font-bold text-slate-800 dark:text-white">{s.value}</p>
                <p className="text-xs text-slate-500">{s.label}</p>
              </div>
            ))}
          </div>
          <button
            onClick={() => setEditOpen(true)}
            className="mt-4 w-full rounded-full bg-gradient-to-r from-violet-500 to-fuchsia-500 py-2.5 font-semibold text-white transition hover:opacity-90"
          >
            Edit Profile
          </button>
        </div>
      </div>

      <div className="mt-6 rounded-3xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-bold text-slate-800 dark:text-white">
              <Icon.Gift className="h-5 w-5 text-fuchsia-500" /> Wallet & gifts
            </h2>
            <p className="text-xs text-slate-500">
              Coin balance, creator earnings, and recent gift ledger.
            </p>
          </div>
          <div className="rounded-2xl bg-gradient-to-r from-amber-400 to-fuchsia-500 px-4 py-2 text-right text-white shadow-sm">
            <p className="text-[10px] uppercase tracking-wide opacity-80">Balance</p>
            <p className="text-lg font-bold">◈ {(wallet?.balance ?? 0).toLocaleString()}</p>
          </div>
        </div>
        <div className="grid gap-2 sm:grid-cols-[0.8fr_1.2fr]">
          <div className="rounded-2xl bg-slate-50 p-3 dark:bg-slate-800">
            <p className="text-xs text-slate-500">Lifetime received</p>
            <p className="mt-1 text-2xl font-bold text-slate-800 dark:text-white">
              ◈ {(wallet?.lifetimeReceived ?? 0).toLocaleString()}
            </p>
            <div className="mt-3 grid gap-2">
              <button
                onClick={() => void handleTopup()}
                disabled={topupWallet.isPending}
                className="rounded-full bg-violet-500 px-3 py-2 text-xs font-semibold text-white disabled:opacity-60"
              >
                Top up ◈ 500
              </button>
              <button
                onClick={() => void handlePayout()}
                disabled={requestPayout.isPending || (wallet?.balance ?? 0) < 250}
                className="rounded-full bg-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-60 dark:bg-slate-700 dark:text-slate-100"
              >
                Request payout ◈ 250
              </button>
            </div>
            {walletMessage && <p className="mt-2 text-xs text-emerald-500">{walletMessage}</p>}
          </div>
          <div className="space-y-2">
            {(wallet?.ledger ?? []).slice(0, 3).map((entry) => (
              <div
                key={entry.id}
                className="flex items-center justify-between rounded-2xl bg-slate-50 p-3 dark:bg-slate-800"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-slate-700 dark:text-slate-200">
                    {entry.description}
                  </p>
                  <p className="text-xs text-slate-400">
                    {entry.counterparty?.handle ?? "Streamly"} · {entry.time}
                  </p>
                </div>
                <span
                  className={entry.type === "gift_received" ? "text-emerald-500" : "text-amber-500"}
                >
                  {entry.type === "gift_received" ? "+" : "-"}◈ {entry.amount.toLocaleString()}
                </span>
              </div>
            ))}
            {(wallet?.ledger ?? []).length === 0 && (
              <p className="rounded-2xl bg-slate-50 p-3 text-sm text-slate-500 dark:bg-slate-800">
                Gift sends and creator earnings will appear here.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Followers preview */}
      <div className="mt-6">
        <h2 className="mb-3 flex items-center gap-2 font-bold text-slate-800 dark:text-white">
          <Icon.Users className="h-5 w-5" /> Recent followers
        </h2>
        <div className="flex gap-3 overflow-x-auto pb-2">
          {followers.length === 0 && (
            <p className="py-3 text-sm text-slate-400">New followers will appear here.</p>
          )}
          {followers.map((u) => (
            <Link
              key={u.id}
              to={`/u/${u.handle.replace(/^@/, "")}`}
              className="flex w-20 shrink-0 flex-col items-center gap-1 text-center"
            >
              <Avatar user={u} size="lg" ring showStatus />
              <span className="truncate w-full text-xs text-slate-600 dark:text-slate-300">
                {u.name.split(" ")[0]}
              </span>
            </Link>
          ))}
        </div>
      </div>

      {isAdmin && (
        <div className="mt-6 rounded-3xl border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-500/20 dark:bg-amber-500/10">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 font-bold text-slate-800 dark:text-white">
                <Icon.Settings className="h-5 w-5 text-amber-500" /> Moderation queue
              </h2>
              <p className="text-xs text-slate-500">
                Review open reports from profiles, feed, and live chat.
              </p>
            </div>
            <span className="rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-amber-600 dark:bg-slate-900">
              {moderationReports.length} open
            </span>
          </div>
          <div className="space-y-2">
            {moderationReports.length === 0 && (
              <p className="rounded-2xl bg-white/70 p-3 text-sm text-slate-500 dark:bg-slate-900/70">
                No open reports right now.
              </p>
            )}
            {moderationReports.slice(0, 5).map((report) => (
              <div
                key={report.id}
                className="rounded-2xl bg-white p-3 text-sm shadow-sm dark:bg-slate-900"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-800 dark:text-white">
                      {report.type} report
                      {report.reportedUser ? ` · ${report.reportedUser.handle}` : ""}
                    </p>
                    <p className="mt-1 line-clamp-2 text-slate-500">{report.reason}</p>
                    <p className="mt-1 text-xs text-slate-400">
                      by {report.reporter.handle} ·{" "}
                      {new Date(report.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col gap-1">
                    <button
                      onClick={() =>
                        updateReport.mutate({
                          id: report.id,
                          status: "resolved",
                          resolutionNote: "Actioned from admin profile queue",
                        })
                      }
                      className="rounded-full bg-emerald-500 px-3 py-1 text-xs font-semibold text-white disabled:opacity-60"
                      disabled={updateReport.isPending}
                    >
                      Resolve
                    </button>
                    <button
                      onClick={() =>
                        updateReport.mutate({
                          id: report.id,
                          status: "dismissed",
                          resolutionNote: "Dismissed from admin profile queue",
                        })
                      }
                      className="rounded-full bg-slate-200 px-3 py-1 text-xs font-semibold text-slate-700 disabled:opacity-60 dark:bg-slate-800 dark:text-slate-200"
                      disabled={updateReport.isPending}
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
          <div className="mt-4 border-t border-amber-200 pt-4 dark:border-amber-500/20">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-sm font-semibold text-slate-800 dark:text-white">
                Payout requests
              </p>
              <span className="text-xs text-slate-500">{adminPayouts.length} pending</span>
            </div>
            <div className="space-y-2">
              {adminPayouts.slice(0, 3).map((payout) => (
                <div
                  key={payout.id}
                  className="flex items-center justify-between gap-3 rounded-2xl bg-white p-3 text-sm dark:bg-slate-900"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-800 dark:text-white">
                      {payout.user.handle} · ◈ {payout.amount.toLocaleString()}
                    </p>
                    <p className="truncate text-xs text-slate-500">
                      {payout.note ?? "Creator payout"}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <button
                      onClick={() => updatePayout.mutate({ id: payout.id, status: "approved" })}
                      disabled={updatePayout.isPending}
                      className="rounded-full bg-emerald-500 px-3 py-1 text-xs font-semibold text-white disabled:opacity-60"
                    >
                      Approve
                    </button>
                    <button
                      onClick={() => updatePayout.mutate({ id: payout.id, status: "rejected" })}
                      disabled={updatePayout.isPending}
                      className="rounded-full bg-slate-200 px-3 py-1 text-xs font-semibold text-slate-700 disabled:opacity-60 dark:bg-slate-800 dark:text-slate-200"
                    >
                      Reject
                    </button>
                  </div>
                </div>
              ))}
              {adminPayouts.length === 0 && (
                <p className="rounded-2xl bg-white/70 p-3 text-sm text-slate-500 dark:bg-slate-900/70">
                  No pending payouts.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Past streams */}
      <div className="mt-6">
        <h2 className="mb-3 flex items-center gap-2 font-bold text-slate-800 dark:text-white">
          <Icon.Video className="h-5 w-5" /> Your streams
        </h2>
        <div className="grid grid-cols-2 gap-3">
          {visibleStreams.map((s) => (
            <div
              key={s.id}
              className="overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
            >
              <div className="relative aspect-video">
                <img
                  src={s.thumbnail}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="h-full w-full object-cover"
                />
                <span className="absolute bottom-1 right-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                  {s.viewers.toLocaleString()} views
                </span>
              </div>
              <p className="truncate p-2 text-xs font-medium text-slate-700 dark:text-slate-200">
                {s.title}
              </p>
            </div>
          ))}
        </div>
      </div>

      {editOpen && (
        <EditProfileModal
          open
          user={session}
          onClose={() => setEditOpen(false)}
          onSave={async (input) => {
            await updateProfile(input);
          }}
        />
      )}
    </div>
  );
}
