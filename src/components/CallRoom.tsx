import { useEffect, useRef, useState } from "react";
import type { Stream, ChatMessage, Reaction, User } from "../types";
import { me, users, initialChat, chatBots, emojis } from "../data";
import { Icon } from "./Icons";
import Avatar from "./Avatar";
import FloatingReactions from "./FloatingReactions";
import Modal from "./Modal";
import { cn } from "../utils/cn";
import { config } from "../config";
import { useAuth } from "../auth/AuthContext";
import { useDisplayMedia, useLocalMedia, type MediaStatus } from "../hooks/useLocalMedia";
import { useLiveKitRoom } from "../hooks/useLiveKitRoom";
import { useRealtimeRoom } from "../hooks/useRealtimeRoom";
import { useWallet } from "../hooks/useData";
import { useReport } from "../hooks/useSocialMutations";

interface Props {
  stream: Stream;
  mode: "watch" | "broadcast" | "group";
  onLeave: () => void;
  onOpenSettings: () => void;
  camOn: boolean;
  micOn: boolean;
  facing: "user" | "environment";
  setCamOn: (v: boolean) => void;
  setMicOn: (v: boolean) => void;
  toggleFacing: () => void;
  onInvite: () => void;
}

let rid = 0;

/** Purely event/timer-driven factory — never called during render. */
function createReaction(emoji: string): Reaction {
  return { id: `r${rid++}`, emoji, x: 5 + Math.random() * 80 };
}

function MediaVideo({
  stream,
  mirrored,
  muted = true,
}: {
  stream: MediaStream;
  mirrored?: boolean;
  muted?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);
  return (
    // Live tracks do not expose a caption file; realtime transcription is planned in Phase 4.
    // eslint-disable-next-line jsx-a11y/media-has-caption
    <video
      ref={ref}
      autoPlay
      muted={muted}
      playsInline
      className={cn("absolute inset-0 h-full w-full object-cover", mirrored && "-scale-x-100")}
    />
  );
}

function VideoTile({
  user,
  big,
  camOn,
  micOn,
  facing,
  pinnedId,
  handRaised,
  isLocal = false,
  localStream,
  localMediaStatus = "idle",
  screenSharing = false,
  remoteStream,
}: {
  user: User;
  big?: boolean;
  camOn: boolean;
  micOn: boolean;
  facing: "user" | "environment";
  pinnedId: string;
  handRaised: boolean;
  isLocal?: boolean;
  localStream?: MediaStream | null;
  localMediaStatus?: MediaStatus;
  screenSharing?: boolean;
  remoteStream?: MediaStream;
}) {
  const showCam = isLocal ? camOn || screenSharing : true;
  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-2xl bg-slate-800 flex items-center justify-center",
        big ? "h-full w-full" : "aspect-video"
      )}
    >
      {showCam ? (
        remoteStream ? (
          <MediaVideo stream={remoteStream} muted={false} />
        ) : isLocal && config.enableMedia ? (
          localStream ? (
            <MediaVideo stream={localStream} mirrored={!screenSharing && facing === "user"} />
          ) : (
            <div className="flex flex-col items-center gap-3 text-slate-300">
              {localMediaStatus === "requesting" ? (
                <span className="h-8 w-8 animate-spin rounded-full border-2 border-white/20 border-t-violet-400" />
              ) : (
                <Avatar user={user} size={big ? "xl" : "lg"} />
              )}
              <span className="text-xs">
                {localMediaStatus === "denied"
                  ? "Camera permission required"
                  : "Connecting camera…"}
              </span>
            </div>
          )
        ) : (
          <div
            className="absolute inset-0"
            style={{
              background: `radial-gradient(circle at 50% 40%, ${user.color}44, #0f172a 75%)`,
            }}
          >
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="text-center">
                <Avatar user={user} size={big ? "xl" : "lg"} ring />
                {isLocal && facing === "environment" && (
                  <span className="mt-2 block text-[10px] text-white/60">Rear camera</span>
                )}
              </div>
            </div>
          </div>
        )
      ) : (
        <div className="flex flex-col items-center gap-2 text-slate-400">
          <Avatar user={user} size={big ? "xl" : "lg"} />
          <Icon.CamOff className="h-5 w-5" />
        </div>
      )}
      <div className="absolute bottom-2 left-2 flex items-center gap-1.5 rounded-lg bg-black/50 px-2 py-1 backdrop-blur">
        {isLocal ? (
          micOn ? (
            <Icon.Mic className="h-3 w-3 text-emerald-400" />
          ) : (
            <Icon.MicOff className="h-3 w-3 text-red-400" />
          )
        ) : (
          <Icon.Mic className="h-3 w-3 text-emerald-400" />
        )}
        <span className="text-xs font-medium text-white">{user.name}</span>
      </div>
      {isLocal && screenSharing && (
        <span className="absolute top-2 left-2 rounded-md bg-violet-500/90 px-2 py-1 text-[10px] font-semibold text-white">
          Sharing screen
        </span>
      )}
      {user.id === pinnedId && (
        <div className="absolute top-2 right-2 rounded-md bg-violet-500/80 p-1">
          <Icon.Pin className="h-3 w-3 text-white" />
        </div>
      )}
      {isLocal && handRaised && (
        <div
          className={cn(
            "absolute left-2 animate-bounce rounded-md bg-amber-400 p-1",
            screenSharing ? "top-10" : "top-2"
          )}
        >
          <Icon.Hand className="h-3.5 w-3.5 text-white" />
        </div>
      )}
    </div>
  );
}

export default function CallRoom({
  stream,
  mode,
  onLeave,
  onOpenSettings,
  camOn,
  micOn,
  facing,
  setCamOn,
  setMicOn,
  toggleFacing,
  onInvite,
}: Props) {
  const { user } = useAuth();
  const localUser = user ?? (mode === "watch" ? me : stream.host);
  const [messages, setMessages] = useState<ChatMessage[]>(initialChat);
  const [reactions, setReactions] = useState<Reaction[]>([]);
  const [input, setInput] = useState("");
  const [showChat, setShowChat] = useState(true);
  const [showEmoji, setShowEmoji] = useState(false);
  const [handRaised, setHandRaised] = useState(false);
  const [screenShare, setScreenShare] = useState(false);
  const [layout, setLayout] = useState<"speaker" | "grid">(mode === "group" ? "grid" : "speaker");
  const [elapsed, setElapsed] = useState(0);
  const [viewers, setViewers] = useState(stream.viewers);
  const [pinned, setPinned] = useState<User>(mode === "watch" ? stream.host : localUser);
  const [likes, setLikes] = useState(0);
  const [showGifts, setShowGifts] = useState(false);
  const [giftToast, setGiftToast] = useState<string | null>(null);
  const [reportMessage, setReportMessage] = useState<ChatMessage | null>(null);
  const [reportReason, setReportReason] = useState("");
  const [reportSent, setReportSent] = useState(false);
  const [reportError, setReportError] = useState("");
  const reportMutation = useReport();
  const { data: wallet, refetch: refetchWallet } = useWallet(Boolean(user));
  const chatEnd = useRef<HTMLDivElement>(null);
  const localMedia = useLocalMedia({
    enabled: config.enableMedia && mode !== "watch",
    camOn,
    micOn,
    facing,
  });
  const displayMedia = useDisplayMedia(config.enableMedia && screenShare && mode !== "watch", () =>
    setScreenShare(false)
  );
  const activeLocalStream =
    screenShare && displayMedia.stream ? displayMedia.stream : localMedia.stream;
  const liveRoom = useLiveKitRoom({
    roomId: stream.id,
    role: mode === "watch" ? "watch" : "publish",
    localStream: mode === "watch" ? null : activeLocalStream,
    screenSharing: screenShare && Boolean(displayMedia.stream),
  });
  const realtime = useRealtimeRoom(stream.id);
  const activeMessages = realtime.enabled ? realtime.messages : messages;
  const activeReactions = realtime.enabled ? realtime.reactions : reactions;
  const activeViewers = realtime.enabled ? realtime.viewers : viewers;
  const activeGiftToast = realtime.enabled ? realtime.latestGift : giftToast;
  const isHost = mode !== "watch" && stream.host.id === localUser.id;

  const spawnReaction = (emoji: string) => {
    if (realtime.enabled) {
      realtime.sendReaction(emoji);
      return;
    }
    const r = createReaction(emoji);
    setReactions((prev) => [...prev, r]);
    setTimeout(() => setReactions((prev) => prev.filter((x) => x.id !== r.id)), 3000);
  };

  const gifts = [
    { id: "rose", e: "🌹", n: "Rose", c: 10 },
    { id: "party", e: "🎉", n: "Party", c: 50 },
    { id: "diamond", e: "💎", n: "Diamond", c: 100 },
    { id: "crown", e: "👑", n: "Crown", c: 250 },
    { id: "rocket", e: "🚀", n: "Rocket", c: 500 },
    { id: "unicorn", e: "🦄", n: "Unicorn", c: 1000 },
  ];

  const sendGift = (g: { id: string; e: string; n: string }) => {
    setShowGifts(false);
    if (realtime.enabled) {
      realtime.sendGift(g.id);
      return;
    }
    setGiftToast(`You sent a ${g.n} ${g.e}`);
    for (let i = 0; i < 5; i++) setTimeout(() => spawnReaction(g.e), i * 120);
    setMessages((m) => [
      ...m,
      {
        id: `g${Date.now()}`,
        user: localUser,
        text: `sent a ${g.n} ${g.e}`,
        time: "now",
        system: true,
      },
    ]);
    setTimeout(() => setGiftToast(null), 2500);
  };

  const connectedUsers: User[] = Object.values(liveRoom.remoteParticipants).map(
    (participant, index) => ({
      id: participant.id,
      name: participant.name,
      handle: `@${participant.id.slice(0, 12)}`,
      avatar: "",
      color: ["#06b6d4", "#ec4899", "#10b981", "#f59e0b"][index % 4],
      status: "online",
      followers: 0,
    })
  );
  const participants: User[] =
    mode === "group"
      ? liveRoom.enabled
        ? [localUser, ...connectedUsers]
        : [localUser, users[0], users[1], users[3], users[6], users[7]]
      : mode === "broadcast"
        ? [localUser]
        : [stream.host];

  useEffect(() => {
    const t = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const refresh = () => void refetchWallet();
    window.addEventListener("streamly:wallet-updated", refresh);
    return () => window.removeEventListener("streamly:wallet-updated", refresh);
  }, [refetchWallet]);

  useEffect(() => {
    if (realtime.enabled) return;
    const t = setInterval(() => {
      setViewers((v) => Math.max(1, v + Math.floor(Math.random() * 21) - 8));
      if (Math.random() > 0.35) {
        const u = users[Math.floor(Math.random() * users.length)];
        const text = chatBots[Math.floor(Math.random() * chatBots.length)];
        setMessages((m) => [...m.slice(-40), { id: `b${Date.now()}`, user: u, text, time: "now" }]);
      }
      if (Math.random() > 0.5) {
        const reaction = createReaction(emojis[Math.floor(Math.random() * emojis.length)]);
        setReactions((current) => [...current, reaction]);
        setTimeout(
          () => setReactions((current) => current.filter((item) => item.id !== reaction.id)),
          3000
        );
      }
    }, 2600);
    return () => clearInterval(t);
  }, [realtime.enabled]);

  useEffect(() => {
    chatEnd.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeMessages]);

  const send = () => {
    if (!input.trim()) return;
    if (realtime.enabled) realtime.sendMessage(input.trim());
    else {
      setMessages((current) => [
        ...current,
        { id: `me${Date.now()}`, user: localUser, text: input.trim(), time: "now" },
      ]);
    }
    setInput("");
  };

  const openReportMessage = (message: ChatMessage) => {
    setReportMessage(message);
    setReportReason("");
    setReportError("");
    setReportSent(false);
  };

  const submitChatReport = async () => {
    if (!reportMessage || !reportReason.trim()) return;
    if (config.enableApi && !user) {
      setReportError("Sign in to report live chat messages.");
      return;
    }
    try {
      await reportMutation.mutateAsync({
        reportedUserId: reportMessage.user.id,
        type: "message",
        entityId: reportMessage.id,
        reason: reportReason.trim(),
      });
      setReportReason("");
      setReportError("");
      setReportSent(true);
    } catch (error) {
      setReportError(error instanceof Error ? error.message : "Unable to send report");
    }
  };

  const moderateChatMessage = (message: ChatMessage, action: "delete" | "mute" | "kick") => {
    if (realtime.enabled) {
      realtime.moderate({
        action,
        messageId: message.id,
        targetUserId: message.user.id.startsWith("guest-") ? undefined : message.user.id,
        reason: action === "delete" ? "Removed by host" : "Live chat moderation",
      });
      return;
    }
    if (action === "delete") {
      setMessages((current) => current.filter((item) => item.id !== message.id));
    } else {
      setGiftToast(`${message.user.name} was ${action === "mute" ? "muted" : "removed"}`);
      window.setTimeout(() => setGiftToast(null), 2_000);
    }
  };

  const fmt = (s: number) =>
    `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

  const isLive = mode !== "watch";

  return (
    <>
      <div className="fixed inset-0 z-40 flex flex-col bg-slate-950 md:flex-row">
        {/* Stage */}
        <div className="relative flex-1 min-h-0">
          <div className="relative h-full w-full p-2 sm:p-4">
            {layout === "speaker" ? (
              <div className="relative h-full">
                <VideoTile
                  user={pinned}
                  big
                  camOn={camOn}
                  micOn={micOn}
                  facing={facing}
                  pinnedId={pinned.id}
                  handRaised={handRaised}
                  isLocal={mode !== "watch" && pinned.id === localUser.id}
                  localStream={activeLocalStream}
                  localMediaStatus={localMedia.status}
                  screenSharing={screenShare && Boolean(displayMedia.stream)}
                  remoteStream={liveRoom.remoteStreams[pinned.id]}
                />
                {participants.length > 1 && (
                  <div className="absolute bottom-4 right-4 flex gap-2">
                    {participants
                      .filter((p) => p.id !== pinned.id)
                      .slice(0, 3)
                      .map((p) => (
                        <button
                          key={p.id}
                          onClick={() => setPinned(p)}
                          className="w-28 sm:w-36 transition hover:scale-105"
                        >
                          <VideoTile
                            user={p}
                            camOn={camOn}
                            micOn={micOn}
                            facing={facing}
                            pinnedId={pinned.id}
                            handRaised={handRaised}
                            isLocal={mode !== "watch" && p.id === localUser.id}
                            localStream={activeLocalStream}
                            localMediaStatus={localMedia.status}
                            screenSharing={screenShare && Boolean(displayMedia.stream)}
                            remoteStream={liveRoom.remoteStreams[p.id]}
                          />
                        </button>
                      ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="grid h-full auto-rows-fr grid-cols-2 gap-2 md:grid-cols-3">
                {participants.map((p) => (
                  <button key={p.id} onClick={() => setPinned(p)}>
                    <VideoTile
                      user={p}
                      camOn={camOn}
                      micOn={micOn}
                      facing={facing}
                      pinnedId={pinned.id}
                      handRaised={handRaised}
                      isLocal={mode !== "watch" && p.id === localUser.id}
                      localStream={activeLocalStream}
                      localMediaStatus={localMedia.status}
                      screenSharing={screenShare && Boolean(displayMedia.stream)}
                      remoteStream={liveRoom.remoteStreams[p.id]}
                    />
                  </button>
                ))}
              </div>
            )}
            <FloatingReactions reactions={activeReactions} />
          </div>

          {/* Top bar */}
          <div className="absolute inset-x-0 top-0 flex items-center justify-between gap-2 p-3 sm:p-4">
            <div className="flex items-center gap-2">
              {isLive && (
                <span className="pulse-live flex items-center gap-1.5 rounded-full bg-red-500 px-2.5 py-1 text-xs font-bold text-white">
                  <Icon.Record className="h-3 w-3" /> LIVE
                </span>
              )}
              <span className="rounded-full bg-black/50 px-2.5 py-1 text-xs font-medium text-white backdrop-blur">
                {fmt(elapsed)}
              </span>
              <span className="flex items-center gap-1 rounded-full bg-black/50 px-2.5 py-1 text-xs font-medium text-white backdrop-blur">
                <Icon.User className="h-3 w-3" /> {activeViewers.toLocaleString()}
              </span>
              {realtime.enabled && (
                <span
                  className={cn(
                    "rounded-full px-2.5 py-1 text-[10px] font-semibold backdrop-blur",
                    realtime.connected ? "bg-violet-500/80 text-white" : "bg-red-500/80 text-white"
                  )}
                >
                  {realtime.connected ? "Chat live" : "Chat offline"}
                </span>
              )}
              {liveRoom.enabled && (
                <span
                  className={cn(
                    "rounded-full px-2.5 py-1 text-[10px] font-semibold backdrop-blur",
                    liveRoom.status === "connected"
                      ? "bg-emerald-500/80 text-white"
                      : liveRoom.status === "error"
                        ? "bg-red-500/80 text-white"
                        : "bg-black/50 text-slate-200"
                  )}
                >
                  {liveRoom.status === "connected"
                    ? "Media connected"
                    : liveRoom.status === "error"
                      ? "Media offline"
                      : "Connecting media…"}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setLayout((l) => (l === "speaker" ? "grid" : "speaker"))}
                className="rounded-full bg-black/50 p-2 text-white backdrop-blur hover:bg-black/70 transition"
              >
                {layout === "speaker" ? (
                  <Icon.Grid className="h-4 w-4" />
                ) : (
                  <Icon.User className="h-4 w-4" />
                )}
              </button>
              <button
                onClick={onInvite}
                className="rounded-full bg-black/50 p-2 text-white backdrop-blur hover:bg-black/70 transition"
              >
                <Icon.Plus className="h-4 w-4" />
              </button>
              <button
                onClick={onOpenSettings}
                className="rounded-full bg-black/50 p-2 text-white backdrop-blur hover:bg-black/70 transition"
              >
                <Icon.Settings className="h-4 w-4" />
              </button>
              <button
                onClick={() => setShowChat((s) => !s)}
                className="rounded-full bg-black/50 p-2 text-white backdrop-blur hover:bg-black/70 transition md:hidden"
              >
                <Icon.Chat className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Stream title */}
          <div className="absolute bottom-24 left-3 right-3 sm:bottom-28 sm:left-4 pointer-events-none">
            <div className="inline-flex max-w-full items-center gap-2 rounded-full bg-black/50 px-3 py-1.5 backdrop-blur">
              <Avatar user={mode === "watch" ? stream.host : localUser} size="xs" />
              <span className="truncate text-sm font-medium text-white">{stream.title}</span>
            </div>
          </div>

          {/* Control bar */}
          <div className="absolute inset-x-0 bottom-0 p-3 sm:p-4">
            <div className="mx-auto flex max-w-xl items-center justify-center gap-2 rounded-2xl bg-black/50 p-2 backdrop-blur-xl">
              <button
                onClick={() => setMicOn(!micOn)}
                aria-label="Toggle microphone"
                className={cn(
                  "rounded-xl p-3 text-white transition",
                  micOn ? "bg-white/10 hover:bg-white/20" : "bg-red-500 hover:bg-red-600"
                )}
              >
                {micOn ? <Icon.Mic className="h-5 w-5" /> : <Icon.MicOff className="h-5 w-5" />}
              </button>
              <button
                onClick={() => setCamOn(!camOn)}
                aria-label="Toggle camera"
                className={cn(
                  "rounded-xl p-3 text-white transition",
                  camOn ? "bg-white/10 hover:bg-white/20" : "bg-red-500 hover:bg-red-600"
                )}
              >
                {camOn ? <Icon.Cam className="h-5 w-5" /> : <Icon.CamOff className="h-5 w-5" />}
              </button>
              <button
                onClick={toggleFacing}
                aria-label="Switch camera"
                className="rounded-xl bg-white/10 p-3 text-white transition hover:bg-white/20"
              >
                <Icon.Switch className="h-5 w-5" />
              </button>
              <button
                onClick={() => mode !== "watch" && setScreenShare((s) => !s)}
                aria-label="Toggle screen share"
                className={cn(
                  "rounded-xl p-3 text-white transition",
                  mode === "watch" ? "hidden" : "hidden sm:block",
                  screenShare
                    ? "bg-violet-500 hover:bg-violet-600"
                    : "bg-white/10 hover:bg-white/20"
                )}
              >
                <Icon.Screen className="h-5 w-5" />
              </button>
              <button
                onClick={() => setHandRaised((h) => !h)}
                aria-label="Raise hand"
                className={cn(
                  "rounded-xl p-3 text-white transition",
                  handRaised ? "bg-amber-400 hover:bg-amber-500" : "bg-white/10 hover:bg-white/20"
                )}
              >
                <Icon.Hand className="h-5 w-5" />
              </button>
              <button
                onClick={() => {
                  setShowGifts((s) => !s);
                  setShowEmoji(false);
                }}
                aria-label="Send a gift"
                className={cn(
                  "rounded-xl p-3 text-white transition",
                  showGifts ? "bg-fuchsia-500" : "bg-white/10 hover:bg-white/20"
                )}
              >
                <Icon.Gift className="h-5 w-5" />
              </button>
              <div className="relative">
                <button
                  onClick={() => {
                    setShowEmoji((s) => !s);
                    setShowGifts(false);
                  }}
                  aria-label="Pick an emoji reaction"
                  className="rounded-xl bg-white/10 p-3 text-white transition hover:bg-white/20"
                >
                  <Icon.Smile className="h-5 w-5" />
                </button>
                {showEmoji && (
                  <>
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label="Close emoji picker"
                      className="fixed inset-0 z-0 cursor-default"
                      onClick={() => setShowEmoji(false)}
                    />
                    <div className="absolute bottom-14 left-1/2 z-10 -translate-x-1/2 flex gap-1 rounded-2xl bg-slate-900 border border-white/10 p-2 shadow-2xl">
                      {emojis.map((e) => (
                        <button
                          key={e}
                          onClick={() => {
                            spawnReaction(e);
                            setShowEmoji(false);
                          }}
                          className="rounded-lg p-1.5 text-xl transition hover:bg-white/10 hover:scale-125"
                        >
                          {e}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
              <button
                onClick={onLeave}
                aria-label="Leave call"
                className="rounded-xl bg-red-500 p-3 text-white transition hover:bg-red-600"
              >
                <Icon.PhoneOff className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* Gifts panel */}
          {showGifts && (
            <div className="absolute inset-x-3 bottom-28 z-10 mx-auto max-w-md rounded-3xl bg-slate-900/95 border border-white/10 p-4 backdrop-blur-xl sm:bottom-32">
              <div className="mb-3 flex items-center justify-between">
                <div>
                  <h4 className="flex items-center gap-2 text-sm font-semibold text-white">
                    <Icon.Gift className="h-4 w-4 text-fuchsia-400" /> Send a gift
                  </h4>
                  <p className="text-[11px] text-slate-400">
                    Wallet: ◈ {(wallet?.balance ?? 0).toLocaleString()}
                  </p>
                </div>
                <button
                  onClick={() => setShowGifts(false)}
                  className="text-slate-400 hover:text-white"
                >
                  <Icon.Close className="h-4 w-4" />
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {gifts.map((g) => (
                  <button
                    key={g.n}
                    onClick={() => sendGift(g)}
                    disabled={Boolean(user) && (wallet?.balance ?? 0) < g.c}
                    className="flex flex-col items-center gap-1 rounded-2xl bg-white/5 p-3 transition hover:bg-white/10 hover:scale-105 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <span className="text-3xl">{g.e}</span>
                    <span className="text-xs font-medium text-white">{g.n}</span>
                    <span className="text-[10px] text-amber-400">◈ {g.c}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {(displayMedia.error || liveRoom.error || realtime.error) && (
            <div className="absolute left-1/2 top-20 z-20 max-w-sm -translate-x-1/2 rounded-full bg-slate-900/90 px-4 py-2 text-center text-xs text-slate-200 shadow-xl">
              {displayMedia.error || liveRoom.error || realtime.error}
            </div>
          )}

          {/* Gift toast */}
          {activeGiftToast && (
            <div className="absolute left-1/2 top-20 z-20 -translate-x-1/2 animate-[slideUp_.3s_ease] rounded-full bg-gradient-to-r from-fuchsia-500 to-amber-400 px-5 py-2 text-sm font-semibold text-white shadow-xl">
              {activeGiftToast}
            </div>
          )}

          {/* Quick like button */}
          <button
            onClick={() => {
              setLikes((l) => l + 1);
              spawnReaction("❤️");
            }}
            className="absolute bottom-24 right-3 sm:right-4 flex flex-col items-center gap-1 text-white"
          >
            <span className="rounded-full bg-black/50 p-3 backdrop-blur transition hover:scale-110 active:scale-90">
              <Icon.Heart className="h-6 w-6" />
            </span>
            <span className="text-xs font-medium">{(stream.viewers + likes).toLocaleString()}</span>
          </button>
        </div>

        {/* Chat sidebar */}
        <div
          className={cn(
            "flex flex-col border-slate-800 bg-slate-900 transition-all md:flex md:w-80 md:border-l md:h-auto",
            showChat ? "h-[45vh] border-t flex" : "hidden"
          )}
        >
          <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
            <h3 className="flex items-center gap-2 font-semibold text-white">
              <Icon.Chat className="h-4 w-4" /> Live Chat
            </h3>
            <span className="text-xs text-slate-400">
              {activeViewers.toLocaleString()} watching
            </span>
          </div>
          <div className="flex-1 space-y-2 overflow-y-auto px-3 py-3">
            {activeMessages.map((m) =>
              m.system ? (
                <div
                  key={m.id}
                  className="flex items-center gap-2 rounded-lg bg-gradient-to-r from-fuchsia-500/20 to-amber-400/10 px-2 py-1.5 text-sm animate-[fade_.3s_ease]"
                >
                  <Avatar user={m.user} size="xs" />
                  <span className="text-amber-200">
                    <span className="font-semibold text-white">{m.user.name}</span> {m.text}
                  </span>
                </div>
              ) : (
                <div key={m.id} className="group flex gap-2 text-sm animate-[fade_.3s_ease]">
                  <Avatar user={m.user} size="xs" />
                  <div className="min-w-0 flex-1">
                    <span className="font-semibold" style={{ color: m.user.color }}>
                      {m.user.name}
                    </span>{" "}
                    <span className="text-slate-300 break-words">{m.text}</span>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
                    {isHost && (
                      <div className="flex gap-1 text-[10px] font-semibold uppercase tracking-wide">
                        <button
                          onClick={() => moderateChatMessage(m, "delete")}
                          className="text-slate-500 hover:text-amber-300"
                        >
                          Delete
                        </button>
                        {!m.user.id.startsWith("guest-") && (
                          <>
                            <button
                              onClick={() => moderateChatMessage(m, "mute")}
                              className="text-slate-500 hover:text-amber-300"
                            >
                              Mute
                            </button>
                            <button
                              onClick={() => moderateChatMessage(m, "kick")}
                              className="text-slate-500 hover:text-amber-300"
                            >
                              Kick
                            </button>
                          </>
                        )}
                      </div>
                    )}
                    <button
                      onClick={() => openReportMessage(m)}
                      className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 transition hover:text-red-400"
                    >
                      Report
                    </button>
                  </div>
                </div>
              )
            )}
            <div ref={chatEnd} />
          </div>
          <div className="border-t border-slate-800 p-3">
            <div className="flex items-center gap-2 rounded-full bg-slate-800 px-3 py-1.5">
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && send()}
                placeholder="Say something..."
                className="flex-1 bg-transparent text-sm text-white placeholder-slate-500 outline-none"
              />
              <button onClick={send} className="text-violet-400 hover:text-violet-300 transition">
                <Icon.Send className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
      <Modal
        open={Boolean(reportMessage)}
        onClose={() => setReportMessage(null)}
        title={reportMessage ? `Report ${reportMessage.user.name}'s message` : "Report message"}
      >
        {reportSent ? (
          <div className="rounded-2xl bg-emerald-50 p-4 text-sm text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-200">
            Thanks — this live chat report was sent to the moderation queue.
          </div>
        ) : (
          <div className="space-y-3">
            {reportMessage && (
              <div className="rounded-2xl bg-slate-50 p-3 text-sm text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                “{reportMessage.text}”
              </div>
            )}
            <p className="text-sm text-slate-500">
              Tell us what happened. Reports are private and help moderators review live chat.
            </p>
            <textarea
              value={reportReason}
              onChange={(event) => setReportReason(event.target.value)}
              placeholder="Describe the issue…"
              className="min-h-28 w-full rounded-2xl border border-slate-200 bg-slate-50 p-3 text-sm outline-none focus:border-violet-400 dark:border-slate-700 dark:bg-slate-800"
            />
            {reportError && <p className="text-xs text-red-500">{reportError}</p>}
            <button
              onClick={() => void submitChatReport()}
              disabled={reportMutation.isPending || reportReason.trim().length < 3}
              className="w-full rounded-full bg-violet-500 py-2.5 text-sm font-semibold text-white transition hover:bg-violet-600 disabled:opacity-60"
            >
              Submit report
            </button>
          </div>
        )}
      </Modal>
    </>
  );
}
