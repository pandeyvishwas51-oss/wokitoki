// Minimal types for the parts of hyperdht (MIT, holepunchto/hyperdht) that AgentMesh uses.
declare module 'hyperdht' {
  import type { Duplex } from 'node:stream';

  export interface KeyPair {
    publicKey: Buffer;
    secretKey: Buffer;
  }
  export interface NodeAddress {
    host: string;
    port: number;
  }
  export interface NoiseStream extends Duplex {
    remotePublicKey: Buffer;
    setKeepAlive(ms: number): void;
  }
  export interface Server {
    listen(keyPair: KeyPair): Promise<void>;
    close(): Promise<void>;
  }
  export default class DHT {
    constructor(opts?: { bootstrap?: (string | NodeAddress)[]; host?: string; port?: number });
    readonly firewalled: boolean;
    ready(): Promise<void>;
    createServer(opts: { firewall?: (remotePublicKey: Buffer) => boolean }, onConnection: (stream: NoiseStream) => void): Server;
    connect(remotePublicKey: Buffer, opts?: { keyPair?: KeyPair }): NoiseStream;
    destroy(): Promise<void>;
  }
}

declare module 'hyperdht/testnet.js' {
  import type { NodeAddress } from 'hyperdht';
  export default function createTestnet(size?: number): Promise<{ bootstrap: NodeAddress[]; destroy(): Promise<void> }>;
}
