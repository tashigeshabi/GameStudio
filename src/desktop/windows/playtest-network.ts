import net from "node:net";

/**
 * 一个播放测试窗口的 SOCKS5 代理，所以插件可以让玩家脱线和退后。
 * 下线结束它携带的每一个连接，就像一个被丢弃的网络所做的：游戏的服务器看到它的套接字异常接近，游戏看到同样的情况，新的连接被拒绝，直到再次上线。
 * 仅按下页面是不够的，因为浏览器在它下面回答 WebSocket 心跳。
 */
export class SwitchableProxy {
  readonly #server = net.createServer((client) => this.#accept(client));
  readonly #sockets = new Set<net.Socket>();
  #online = true;

  /** 在一个自由回路端口上听，然后返回。 */
  async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.#server.once("error", reject);
      this.#server.listen(0, "127.0.0.1", () => {
        this.#server.off("error", reject);
        resolve();
      });
    });
    return (this.#server.address() as net.AddressInfo).port;
  }

  get online(): boolean { return this.#online; }

  setOnline(online: boolean): void {
    this.#online = online;
    if (online) return;
    for (const socket of [...this.#sockets]) socket.destroy();
  }

  close(): void {
    this.setOnline(false);
    this.#server.close();
  }

  #track(socket: net.Socket): void {
    this.#sockets.add(socket);
    socket.once("close", () => this.#sockets.delete(socket));
  }

  #accept(client: net.Socket): void {
    if (!this.#online) {
      client.destroy();
      return;
    }
    this.#track(client);
    client.on("error", () => client.destroy());
    client.once("data", (greeting) => {
      // 版本5，没有认证：铬没有其他任何提供。
      if (greeting[0] !== 5) return client.destroy();
      client.write(Buffer.from([5, 0]));
      client.once("data", (request) => this.#connect(client, request));
    });
  }

  #connect(client: net.Socket, request: Buffer): void {
    const destination = socksDestination(request);
    if (!destination || !this.#online) {
      // 命令不支持，或者网络在被请求时被关闭。
      client.end(Buffer.from([5, destination ? 3 : 7, 0, 1, 0, 0, 0, 0, 0, 0]));
      return;
    }
    const upstream = net.connect(destination.port, destination.host);
    this.#track(upstream);
    const end = () => {
      client.destroy();
      upstream.destroy();
    };
    let connected = false;
    upstream.once("connect", () => {
      connected = true;
      client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("error", () => {
      // 连接被拒绝，之前，任何事情被管道。
      if (!connected && client.writable) client.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0]));
      end();
    });
    upstream.once("close", end);
    client.once("close", end);
  }
}

/** SOCKS5 CONNECT 请求去的地方，或者 undefined 针对任何其他请求。 */
export function socksDestination(request: Buffer): { host: string; port: number } | undefined {
  if (request.length < 7 || request[0] !== 5 || request[1] !== 1) return undefined;
  const type = request[3];
  let host: string;
  let offset: number;
  if (type === 1 && request.length >= 10) {
    host = [...request.subarray(4, 8)].join(".");
    offset = 8;
  } else if (type === 3) {
    const length = request[4]!;
    if (request.length < 5 + length + 2) return undefined;
    host = request.subarray(5, 5 + length).toString("utf8");
    offset = 5 + length;
  } else if (type === 4 && request.length >= 22) {
    const words: string[] = [];
    for (let index = 4; index < 20; index += 2) words.push(request.readUInt16BE(index).toString(16));
    host = words.join(":");
    offset = 20;
  } else {
    return undefined;
  }
  return { host, port: request.readUInt16BE(offset) };
}
