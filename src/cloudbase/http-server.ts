type CoreHandler = (request: Request) => Promise<Response>;

export interface NodeRequestLike extends AsyncIterable<Uint8Array | string> {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
}

export interface NodeResponseLike {
  statusCode: number;
  setHeader(name: string, value: string | string[]): void;
  end(value?: Uint8Array): void;
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

async function requestBody(request: NodeRequestLike): Promise<Uint8Array | undefined> {
  const method = request.method?.toUpperCase() ?? "GET";
  if (method === "GET" || method === "HEAD") return undefined;
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const value of request) {
    const chunk = typeof value === "string" ? new TextEncoder().encode(value) : value;
    chunks.push(chunk);
    total += chunk.byteLength;
  }
  if (total === 0) return undefined;
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

function requestHeaders(values: NodeRequestLike["headers"]): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(values)) {
    if (Array.isArray(value)) {
      for (const entry of value) headers.append(name, entry);
    } else if (value !== undefined) {
      headers.set(name, value);
    }
  }
  return headers;
}

function setResponseHeaders(target: NodeResponseLike, source: Headers): void {
  const values = source as Headers & { getSetCookie?: () => string[] };
  source.forEach((value, name) => {
    if (name.toLowerCase() !== "set-cookie") target.setHeader(name, value);
  });
  const cookies = values.getSetCookie?.() ?? (source.get("set-cookie") ? [source.get("set-cookie")!] : []);
  if (cookies.length > 0) target.setHeader("set-cookie", cookies);
}

export function createNodeRequestHandler(core: CoreHandler) {
  return async (incoming: NodeRequestLike, outgoing: NodeResponseLike): Promise<void> => {
    try {
      const headers = requestHeaders(incoming.headers);
      const host = headerValue(incoming.headers["x-forwarded-host"])
        ?? headerValue(incoming.headers.host)
        ?? "localhost";
      const protocol = headerValue(incoming.headers["x-forwarded-proto"]) ?? "https";
      const body = await requestBody(incoming);
      const init: RequestInit & { duplex?: "half" } = {
        method: incoming.method ?? "GET",
        headers,
        ...(body === undefined ? {} : {
          body: new Blob([body.buffer as ArrayBuffer]),
          duplex: "half",
        }),
      };
      const response = await core(new Request(`${protocol}://${host}${incoming.url ?? "/"}`, init));
      outgoing.statusCode = response.status;
      setResponseHeaders(outgoing, response.headers);
      outgoing.end(new Uint8Array(await response.arrayBuffer()));
    } catch (error) {
      console.error("CloudBase HTTP bridge failed", error);
      outgoing.statusCode = 500;
      outgoing.setHeader("content-type", "application/json; charset=utf-8");
      outgoing.end(new TextEncoder().encode(JSON.stringify({ error: "服务器暂时不可用" })));
    }
  };
}
