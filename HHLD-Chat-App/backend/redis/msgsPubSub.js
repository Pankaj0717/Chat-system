import dotenv from "dotenv"
dotenv.config()

import Redis from 'ioredis'

const redisPort = process.env.REDIS_PORT
  ? Number(process.env.REDIS_PORT)
  : 6379;
const redisTlsSetting = process.env.REDIS_TLS?.toLowerCase();

if (!Number.isInteger(redisPort) || redisPort < 1 || redisPort > 65535) {
  throw new Error('REDIS_PORT must be a valid TCP port');
}
if (redisTlsSetting && !['true', 'false'].includes(redisTlsSetting)) {
  throw new Error('REDIS_TLS must be either "true" or "false"');
}

const redisOptions = {
  host: process.env.REDIS_HOST || '127.0.0.1',
  port: redisPort,
  ...(process.env.REDIS_PWD ? { password: process.env.REDIS_PWD } : {}),
  ...(process.env.REDIS_USER ? { username: process.env.REDIS_USER } : {}),
  ...(redisTlsSetting === 'false' ? {} : { tls: {} })
};

const subscriber = new Redis({ ...redisOptions, autoResubscribe: false });
const publisher = new Redis({ ...redisOptions, enableOfflineQueue: false, commandTimeout: 4000 });

export const redisCommands = publisher;

subscriber.on('error', (error) => {
  console.error('Redis subscriber error:', error.message);
});
publisher.on('error', (error) => {
  console.error('Redis publisher error:', error.message);
});

export async function checkRedis() {
  if (subscriber.status !== "ready" || publisher.status !== "ready") throw new Error("Redis unavailable");
  await publisher.ping();
}

export async function subscribe(channel, callback, onResubscribe) {
  subscriber.on("message", (receivedChannel, message) => {
    if (receivedChannel === channel) callback(message);
  });
  await subscriber.subscribe(channel);
  subscriber.on("ready", async () => {
    try {
      await subscriber.subscribe(channel);
      onResubscribe?.();
    } catch (error) {
      console.error("Unable to restore Redis subscription:", error.message);
    }
  });
}

export async function publish(channel, message) {
  try {
    await publisher.publish(channel, message);
  } catch (error) {
    console.error('Error publishing message:', error);
    throw error;
  }
}
