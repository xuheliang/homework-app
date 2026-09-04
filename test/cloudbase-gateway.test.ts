import { describe, expect, it, vi } from "vitest";
import { createGatewayHandler } from "../src/cloudbase/gateway-handler";

describe("CloudBase gateway bridge", () => {
  it("maps a gateway event to a Fetch request and integration response", async () => {
    const invocationContext = {
      extendedContext: {
        envId: "homeapp-test",
        tmpSecret: { secretId: "id", secretKey: "key", token: "token" },
      },
    };
    const core = vi.fn(async (request: Request, context: unknown) => {
      expect(request.url).toBe("https://home.example/api/login?source=test");
      expect(request.method).toBe("POST");
      expect(request.headers.get("cookie")).toBe("hw_session=old");
      expect(await request.json()).toEqual({ name: "zouzou" });
      expect(context).toBe(invocationContext);
      return new Response('{"ok":true}', {
        status: 201,
        headers: {
          "content-type": "application/json",
          "set-cookie": "hw_session=new; Path=/; HttpOnly",
        },
      });
    });
    const handler = createGatewayHandler(core);

    const result = await handler({
      path: "/api/login",
      httpMethod: "POST",
      headers: {
        host: "home.example",
        cookie: "hw_session=old",
        "content-type": "application/json",
        "x-forwarded-proto": "https",
      },
      queryStringParameters: { source: "test" },
      body: '{"name":"zouzou"}',
      isBase64Encoded: false,
    }, invocationContext);

    expect(result).toMatchObject({
      statusCode: 201,
      body: '{"ok":true}',
      isBase64Encoded: false,
    });
    expect(result.headers["set-cookie"]).toBe("hw_session=new; Path=/; HttpOnly");
  });

  it("returns binary images as base64", async () => {
    const handler = createGatewayHandler(async () => new Response(
      new Uint8Array([0, 1, 2, 255]),
      { headers: { "content-type": "image/png" } },
    ));

    const result = await handler({
      path: "/api/submission-images/1",
      httpMethod: "GET",
      headers: { host: "home.example" },
    });

    expect(result.isBase64Encoded).toBe(true);
    expect(result.body).toBe("AAEC/w==");
  });
});
