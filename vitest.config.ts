import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.{ts,js}"],
    exclude: ["test/**/*.dom.test.js", "test/**/*.miniprogram.test.js"],
  },
});
