declare module "web-push" {
  export interface PushSubscription {
    endpoint: string;
    expirationTime?: number | null;
    keys: { p256dh: string; auth: string };
  }
  export interface WebPushError extends Error {
    statusCode: number;
    body: string;
    endpoint: string;
  }
  interface WebPush {
    generateVAPIDKeys(): { publicKey: string; privateKey: string };
    setVapidDetails(subject: string, publicKey: string, privateKey: string): void;
    sendNotification(
      subscription: PushSubscription,
      payload?: string | Buffer | null,
      options?: Record<string, unknown>
    ): Promise<{ statusCode: number; body: string; headers: Record<string, string> }>;
  }
  const webpush: WebPush;
  export default webpush;
}
