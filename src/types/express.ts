// Minimal Express type definitions for the middleware
export interface Request {
  method: string;
  url: string;
  path: string;
  ip?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors the Express/Fastify typings (any there too); 1.x public type
  query: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors the Express/Fastify typings (any there too); 1.x public type
  body?: any;
  headers: Record<string, string | string[] | undefined>;
  socket: {
    remoteAddress?: string;
  };
}

export interface Response {
  statusCode: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors the Express/Fastify typings (any there too); 1.x public type
  send(data: any): Response;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors the Express/Fastify typings (any there too); 1.x public type
  json(data: any): Response;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors the Express/Fastify typings (any there too); 1.x public type
  on(event: string, listener: (...args: any[]) => void): void;
  get(field: string): string | undefined;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors the Express/Fastify typings (any there too); 1.x public type
export type NextFunction = (err?: any) => void;
