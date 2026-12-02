// Minimal Fastify type definitions for the middleware
export interface FastifyRequest {
  method: string;
  url: string;
  ip: string;
  hostname: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors the Express/Fastify typings (any there too); 1.x public type
  query?: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors the Express/Fastify typings (any there too); 1.x public type
  body?: any;
  headers: Record<string, string | string[] | undefined>;
}

export interface FastifyReply {
  statusCode: number;
  header(key: string, value: string): void;
  // Same as Fastify's own reply.getHeader(): header values may be numbers or arrays
  getHeader(key: string): string | number | string[] | undefined;
}

export interface FastifyInstance {
  addHook(
    name: string,
    hook: (request: FastifyRequest, reply: FastifyReply, error?: Error) => Promise<void>
  ): void;
}
