type CoreHandler = (request: Request, context: unknown) => Promise<Response>;

export interface CloudBaseGatewayEvent {
  path?: string;
  rawPath?: string;
  httpMethod?: string;
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  queryStringParameters?: Record<string, string | string[] | undefined> | null;
  rawQueryString?: string;
  body?: string | null;
  isBase64Encoded?: boolean;
  requestContext?: { domainName?: string };
}

export interface CloudBaseGatewayResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  isBase64Encoded: boolean;
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function requestHeaders(values: CloudBaseGatewayEvent["headers"]): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(values ?? {})) {
    if (Array.isArray(value)) {
      for (const entry of value) headers.append(name, entry);
    } else if (value !== undefined) {
      headers.set(name, value);
    }
  }
  return headers;
}

function queryString(event: CloudBaseGatewayEvent): string {
  if (event.rawQueryString) return event.rawQueryString;
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(event.queryStringParameters ?? {})) {
    if (Array.isArray(value)) {
      for (const entry of value) search.append(name, entry);
    } else if (value !== undefined) {
      search.set(name, value);
    }
  }
  return search.toString();
}

function eventBody(event: CloudBaseGatewayEvent, method: string): Blob | undefined {
  if (method === "GET" || method === "HEAD" || event.body == null) return undefined;
  const bytes = event.isBase64Encoded
    ? new Uint8Array(Buffer.from(event.body, "base64"))
    : new TextEncoder().encode(event.body);
  return new Blob([bytes]);
}

function responseHeaders(source: Headers): Record<string, string> {
  const headers: Record<string, string> = {};
  source.forEach((value, name) => {
    headers[name.toLowerCase()] = value;
  });
  return headers;
}

function isBinaryResponse(response: Response): boolean {
  const type = response.headers.get("content-type")?.toLowerCase() ?? "";
  // 非文本响应必须走 base64：PDF 等二进制若被 TextDecoder 当文本解码会损坏字节流，
  // 客户端收到的就不是有效文件（历史上表现为“附件打开失败”，网关侧 curl 显示
  // content-length 与 body 不符）。除图片/octet-stream 外，PDF 也要按二进制处理。
  return type.startsWith("image/") || type === "application/octet-stream" || type === "application/pdf";
}

export function createGatewayHandler(core: CoreHandler) {
  return async (event: CloudBaseGatewayEvent, context?: unknown): Promise<CloudBaseGatewayResponse> => {
    const headers = requestHeaders(event.headers);
    const host = first(event.headers?.["x-forwarded-host"])
      ?? first(event.headers?.host)
      ?? event.requestContext?.domainName
      ?? "localhost";
    const protocol = first(event.headers?.["x-forwarded-proto"]) ?? "https";
    const path = event.rawPath ?? event.path ?? "/";
    const search = queryString(event);
    const method = (event.httpMethod ?? event.method ?? "GET").toUpperCase();
    const body = eventBody(event, method);
    const init: RequestInit & { duplex?: "half" } = {
      method,
      headers,
      ...(body ? { body, duplex: "half" } : {}),
    };
    const response = await core(new Request(
      `${protocol}://${host}${path}${search ? `?${search}` : ""}`,
      init,
    ), context);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const binary = isBinaryResponse(response);
    return {
      statusCode: response.status,
      headers: responseHeaders(response.headers),
      body: binary ? Buffer.from(bytes).toString("base64") : new TextDecoder().decode(bytes),
      isBase64Encoded: binary,
    };
  };
}
