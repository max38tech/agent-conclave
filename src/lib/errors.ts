export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "HttpError";
  }
}
export const badRequest = (m: string) => new HttpError(400, m);
export const unauthorized = (m = "Authentication required") => new HttpError(401, m);
export const forbidden = (m = "Admin role required") => new HttpError(403, m);
export const notFound = (m = "Not found") => new HttpError(404, m);
export const conflict = (m: string, extra: Record<string, unknown> = {}) => new HttpError(409, m, extra);
export const notConfigured = (m = "Agent Conclave backend is not configured. See docs/SETUP.md.") =>
  new HttpError(503, m);
