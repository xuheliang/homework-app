import { describe, expect, it } from "vitest";
import configText from "../cloudbaserc.json?raw";

describe("CloudBase deployment configuration", () => {
  const config = JSON.parse(configText);

  it("targets the requested Shanghai PostgreSQL environment", () => {
    expect(config.version).toBe("2.1");
    expect(config.envId).toBe("homeapp-d4gmpaq7289e0c8a8");
    expect(config.region).toBe("ap-shanghai");
    expect(config.database).toEqual({
      type: "postgresql",
      migrations: "./cloudbase/migrations",
    });
  });

  it("deploys the API and scheduled cleanup with secret interpolation", () => {
    expect(config.functions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: "homework-api",
        type: "Event",
        runtime: "Nodejs20.19",
        handler: "index.main",
        envVariables: expect.objectContaining({
          ADMIN_PASSWORD: "{{env.ADMIN_PASSWORD}}",
          CLOUDBASE_APIKEY: "{{env.CLOUDBASE_APIKEY}}",
        }),
      }),
      expect.objectContaining({
        name: "homework-cleanup",
        type: "Event",
        envVariables: expect.objectContaining({
          CLOUDBASE_APIKEY: "{{env.CLOUDBASE_APIKEY}}",
        }),
        triggers: [expect.objectContaining({
          name: "cleanup-weekly",
          type: "timer",
          config: "0 0 3 * * 1 *",
        })],
      }),
    ]));
  });

  it("routes API requests before the static site on the default domain", () => {
    expect(config.hosting).toContainEqual(expect.objectContaining({
      name: "homework-web",
      root: "./public",
      framework: "static",
      outputDir: ".",
      deployPath: "/",
    }));
    expect(config.gateway.routes[0]).toEqual(expect.objectContaining({
      path: "/api",
      target: "function:homework-api",
      enablePathTransmission: true,
    }));
    expect(config.gateway.routes[1]).toEqual(expect.objectContaining({
      path: "/",
      target: "hosting:homework-web",
    }));
  });
});
