import { describe, expect, it, vi } from "vitest";
import { createNodeRequestHandler } from "../src/cloudbase/http-server";

function request(
  body = "",
  values: Record<string, unknown> = {},
) {
  return {
    method: "POST",
    url: "/api/example?value=1",
    headers: {
      host: "homeapp.example",
      cookie: "hw_session=abc",
      "content-type": "application/json",
    },
    async *[Symbol.asyncIterator]() {
      if (body) yield Buffer.from(body);
    },
    ...values,
  };
}

function response() {
  const chunks: Uint8Array[] = [];
  const headers = new Map<string, string | string[]>();
  return {
    statusCode: 0,
    setHeader(name: string, value: string | string[]) {
      headers.set(name.toLowerCase(), value);
    },
    end(value?: Uint8Array) {
      if (value) chunks.push(value);
    },
    get body() {
      const size = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
      const combined = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return combined;
    },
    headers,
  };
}

describe("CloudBase HTTP bridge", () => {
  it("preserves method, URL, headers, cookies, JSON body, and response headers", async () => {
    const core = vi.fn(async (incoming: Request) => {
      expect(incoming.method).toBe("POST");
      expect(incoming.url).toBe("https://homeapp.example/api/example?value=1");
      expect(incoming.headers.get("cookie")).toBe("hw_session=abc");
      expect(await incoming.json()).toEqual({ ok: true });
      return new Response(JSON.stringify({ received: true }), {
        status: 201,
        headers: {
          "content-type": "application/json",
          "set-cookie": "hw_session=next; Path=/; HttpOnly",
        },
      });
    });
    const handler = createNodeRequestHandler(core);
    const outgoing = response();

    await handler(request('{"ok":true}'), outgoing);

    expect(core).toHaveBeenCalledOnce();
    expect(outgoing.statusCode).toBe(201);
    expect(outgoing.headers.get("content-type")).toContain("application/json");
    expect(outgoing.headers.get("set-cookie")).toEqual(["hw_session=next; Path=/; HttpOnly"]);
    expect(new TextDecoder().decode(outgoing.body)).toBe('{"received":true}');
  });

  it("preserves binary bodies and error status codes", async () => {
    const handler = createNodeRequestHandler(async () => new Response(
      new Uint8Array([0, 1, 2, 255]),
      { status: 403, headers: { "content-type": "image/png" } },
    ));
    const outgoing = response();

    await handler(request("", { method: "GET", url: "/api/image" }), outgoing);

    expect(outgoing.statusCode).toBe(403);
    expect(outgoing.headers.get("content-type")).toBe("image/png");
    expect(outgoing.body).toEqual(new Uint8Array([0, 1, 2, 255]));
  });
});
