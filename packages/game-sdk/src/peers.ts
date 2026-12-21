/**
 * 拥有室的页面通过 WebRTC 直接连接到彼此。
 * 每页仍然通过服务发送所有信息，服务会保持房间，同步延迟到达，并到达玩家无法直接连接；在打开时，状态和消息也会直接发送给该玩家，而无需前往服务或等待其勾选。
 * 每两名玩家获得一个连接，通过服务（p2p.signal）设置：拥有较低 ID 报价的玩家，其他答案，在找到时都会发送他们的网络候选人。
 * 联系有两个渠道：状态、无秩序和永不怨恨，因为较新的渠道随之而来；信息、命令和可靠。
 * 未能及时开放的，在稍后放弃，再次提出。
 * 直接连接向其他人透露每个玩家的网络地址，所以一个游戏会打开它们（createMultiplayerClient 的p2p选项）。
 * 它们打开时，双方玩家都有 IPv6，或者至少有一人坐在每套座保持一个端口的 NAT 后面；两侧对称的 NATs，在移动 IPv4 和办公网络上常见，留在服务上。
 */
import { isRecord } from "./multiplayer-protocol.js";

export type PeerStatus = "connecting" | "open" | "failed";

/** 公共 STUN 服务器，该服务器告诉一页其公开地址；两者均来自中国大陆。 */
export const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];
/** 玩家较多的房间没有连接到任何：每个页面都会互相连接。 */
export const P2P_MAX_PLAYERS = 8;
/** 连接在放弃之前需要多长时间才能打开。 */
export const P2P_CONNECT_TIMEOUT_MS = 15_000;
/** 放弃了献礼版之后多久又尝试了一次。 */
export const P2P_RETRY_MS = 60_000;
/** 这么长的时间里找到的候选人在一个信号中出去给服务处留几个消息。 */
const CANDIDATE_BATCH_MS = 200;
/** 远远落后的状态频道跳过状态而不是排队：一个更新的频道跟着。 */
const STATE_BUFFER_LIMIT = 64 * 1024;

export interface PeerOptions {
  iceServers?: RTCIceServer[];
  /** @internal RTCPeerConnection 的替身，用于测试。 */
  peerConnection?: new (configuration: RTCConfiguration) => RTCPeerConnection;
}

export interface PeerHooks {
  /** 通过服务向另一个玩家发送连接设置。 */
  signal(to: string, data: Record<string, unknown>): void;
  playerId(): string | undefined;
  /** 直接从玩家那里得到的状态包。 */
  state(from: string, packet: unknown): void;
  /** 直接从玩家那里得到的信息包。 */
  message(from: string, packet: unknown): void;
}

interface Peer {
  pc: RTCPeerConnection;
  states: RTCDataChannel;
  messages: RTCDataChannel;
  status: PeerStatus;
  /** 找到候选人，尚未发送。 */
  outgoing: RTCIceCandidateInit[];
  batch?: ReturnType<typeof setTimeout>;
  /** 候选人在对方描述之前就已经到场了。 */
  incoming: RTCIceCandidateInit[];
  timeout: ReturnType<typeof setTimeout>;
}

export class PeerMesh {
  private readonly peers = new Map<string, Peer>();
  /** 玩家的连接被放弃，当献祭页面可能再次尝试。 */
  private readonly failed = new Map<string, number>();
  private wanted = new Set<string>();
  private readonly factory?: new (configuration: RTCConfiguration) => RTCPeerConnection;
  private readonly iceServers: RTCIceServer[];

  constructor(
    private readonly hooks: PeerHooks,
    options: PeerOptions = {},
  ) {
    this.factory = options.peerConnection ?? (typeof RTCPeerConnection === "function" ? RTCPeerConnection : undefined);
    this.iceServers = options.iceServers ?? DEFAULT_ICE_SERVERS;
  }

  /** 此浏览器是否可以直接连接。 */
  get available(): boolean {
    return this.factory !== undefined;
  }

  /** 对方的玩家本页试图直接接触，以及如何进行。 */
  status(): Record<string, PeerStatus> {
    const status: Record<string, PeerStatus> = {};
    for (const id of this.failed.keys()) status[id] = "failed";
    for (const [id, peer] of this.peers) status[id] = peer.status;
    return status;
  }

  /** 国家或信息现在是否直接到达任何人手中。 */
  get open(): boolean {
    for (const peer of this.peers.values()) if (peer.status === "open") return true;
    return false;
  }

  /** 现在房间里的玩家：连接到新来的，丢掉那些不见了。 */
  update(players: readonly string[]): void {
    const me = this.hooks.playerId();
    if (!this.available || me === undefined) return;
    const others = players.filter((id) => id !== me);
    this.wanted = new Set(others.length < P2P_MAX_PLAYERS ? others : []);
    for (const id of [...this.peers.keys()]) if (!this.wanted.has(id)) this.drop(id);
    for (const id of [...this.failed.keys()]) if (!this.wanted.has(id)) this.failed.delete(id);
    const now = Date.now();
    for (const id of this.wanted)
      if (me < id && !this.peers.has(id) && (this.failed.get(id) ?? 0) <= now) void this.offer(id);
  }

  /** 连接设置通过服务发送的另外一个玩家。 */
  async receive(from: string, data: unknown): Promise<void> {
    const me = this.hooks.playerId();
    if (!this.available || me === undefined || from === me || !isRecord(data)) return;
    try {
      const description = isRecord(data.description) ? data.description : undefined;
      if (description?.type === "offer" && typeof description.sdp === "string") {
        // 下 ID 的报价；另一种方式的报价是错误的，而不是第二次连接。
        if (me < from || (!this.wanted.has(from) && this.peers.size >= P2P_MAX_PLAYERS - 1)) return;
        // 一个新的报价取代了它面前的连接，就像另一个页面再次尝试时一样。
        this.drop(from);
        this.failed.delete(from);
        const peer = this.create(from);
        await peer.pc.setRemoteDescription({ type: "offer", sdp: description.sdp });
        await this.addIncoming(peer);
        await peer.pc.setLocalDescription(await peer.pc.createAnswer());
        if (this.peers.get(from) !== peer) return;
        this.hooks.signal(from, { description: { type: "answer", sdp: peer.pc.localDescription!.sdp } });
      } else if (description?.type === "answer" && typeof description.sdp === "string") {
        const peer = this.peers.get(from);
        if (!peer || peer.pc.remoteDescription) return;
        await peer.pc.setRemoteDescription({ type: "answer", sdp: description.sdp });
        await this.addIncoming(peer);
      }
      if (Array.isArray(data.candidates)) {
        const peer = this.peers.get(from);
        if (!peer) return;
        for (const candidate of data.candidates.slice(0, 32)) if (isRecord(candidate)) peer.incoming.push(candidate as RTCIceCandidateInit);
        if (peer.pc.remoteDescription) await this.addIncoming(peer);
      }
    } catch {
      this.fail(from);
    }
  }

  /** 向每个直接接触到的玩家发送状态包。 */
  sendState(packet: unknown): void {
    this.send("states", packet);
  }

  /** 向每个直接接触到的玩家发送消息包。 */
  sendMessage(packet: unknown): void {
    this.send("messages", packet);
  }

  close(): void {
    for (const id of [...this.peers.keys()]) this.drop(id);
    this.failed.clear();
    this.wanted.clear();
  }

  private send(channel: "states" | "messages", packet: unknown): void {
    let text: string | undefined;
    for (const peer of this.peers.values()) {
      const target = peer[channel];
      if (peer.status !== "open" || target.readyState !== "open") continue;
      if (channel === "states" && target.bufferedAmount > STATE_BUFFER_LIMIT) continue;
      try {
        target.send((text ??= JSON.stringify(packet)));
      } catch {
        /* 频道在检查和发送之间关闭；连接本身的事件结束。 */
      }
    }
  }

  private async offer(id: string): Promise<void> {
    const peer = this.create(id);
    try {
      await peer.pc.setLocalDescription(await peer.pc.createOffer());
      if (this.peers.get(id) !== peer) return;
      this.hooks.signal(id, { description: { type: "offer", sdp: peer.pc.localDescription!.sdp } });
    } catch {
      this.fail(id);
    }
  }

  private create(id: string): Peer {
    const pc = new this.factory!({ iceServers: this.iceServers });
    // 双方制作相同的两条渠道，因此两条渠道都不愿等待对方的消息。
    const states = pc.createDataChannel("states", { negotiated: true, id: 0, ordered: false, maxRetransmits: 0 });
    const messages = pc.createDataChannel("messages", { negotiated: true, id: 1 });
    const peer: Peer = {
      pc,
      states,
      messages,
      status: "connecting",
      outgoing: [],
      incoming: [],
      timeout: setTimeout(() => peer.status !== "open" && this.fail(id), P2P_CONNECT_TIMEOUT_MS),
    };
    this.peers.set(id, peer);
    pc.onicecandidate = (event) => {
      if (!event.candidate?.candidate || this.peers.get(id) !== peer) return;
      peer.outgoing.push(event.candidate.toJSON());
      peer.batch ??= setTimeout(() => {
        peer.batch = undefined;
        if (this.peers.get(id) !== peer || !peer.outgoing.length) return;
        this.hooks.signal(id, { candidates: peer.outgoing.splice(0) });
      }, CANDIDATE_BATCH_MS);
    };
    const opened = () => {
      if (this.peers.get(id) !== peer || states.readyState !== "open" || messages.readyState !== "open") return;
      peer.status = "open";
      clearTimeout(peer.timeout);
    };
    states.onopen = opened;
    messages.onopen = opened;
    const closed = () => this.peers.get(id) === peer && this.fail(id);
    states.onclose = closed;
    messages.onclose = closed;
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") closed();
    };
    states.onmessage = (event) => this.deliver(id, peer, event, this.hooks.state);
    messages.onmessage = (event) => this.deliver(id, peer, event, this.hooks.message);
    return peer;
  }

  private deliver(id: string, peer: Peer, event: MessageEvent, to: (from: string, packet: unknown) => void): void {
    if (this.peers.get(id) !== peer || typeof event.data !== "string") return;
    let packet: unknown;
    try {
      packet = JSON.parse(event.data);
    } catch {
      return;
    }
    to(id, packet);
  }

  private async addIncoming(peer: Peer): Promise<void> {
    for (const candidate of peer.incoming.splice(0)) {
      try {
        await peer.pc.addIceCandidate(candidate);
      } catch {
        /* 浏览器无法使用的一个候选选项不会结束连接。 */
      }
    }
  }

  /** 放弃连接；提供页面在 P2P_RETRY_MS 之后再次尝试。 */
  private fail(id: string): void {
    this.drop(id);
    if (this.wanted.has(id)) this.failed.set(id, Date.now() + P2P_RETRY_MS);
  }

  private drop(id: string): void {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    clearTimeout(peer.timeout);
    clearTimeout(peer.batch);
    for (const channel of [peer.states, peer.messages]) {
      channel.onopen = channel.onclose = channel.onmessage = null;
    }
    peer.pc.onicecandidate = peer.pc.onconnectionstatechange = null;
    peer.pc.close();
  }
}
