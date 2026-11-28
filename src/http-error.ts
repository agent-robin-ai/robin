// An error carrying an HTTP status; the /api handler in index.ts returns it to the client instead of alerting.
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
