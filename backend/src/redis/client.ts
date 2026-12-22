import { RedisClient } from "bun";
import { config } from "../config";

// Bun's client reconnects automatically and queues commands while offline.
export const redisClient = new RedisClient(config.redisUrl);

redisClient.onconnect = () => console.log("[Redis] Connected");
redisClient.onclose = (error) => console.error("[Redis] Connection closed:", error?.message ?? error);
