import { handleRequest } from "../index";
import { createGatewayHandler } from "./gateway-handler";
import { createCloudBaseEnvironment } from "./runtime";

export const main = createGatewayHandler((request) =>
  handleRequest(request, createCloudBaseEnvironment())
);
