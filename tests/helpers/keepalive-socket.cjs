"use strict";
// Drives a gateway handler over a real keep-alive socket: an oversized POST, then a second request on the same
// connection. Fake request streams cannot show whether the rest of a refused body is drained; a real socket can.
const http = require("node:http");
const net = require("node:net");

const head = (method, url, headers, length) => [
  `${method} ${url} HTTP/1.1`, "Connection: keep-alive",
  ...Object.entries(headers).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}: ${value}`),
  ...(length === undefined ? [] : [`Content-Length: ${length}`]), "", "",
].join("\r\n");

// Resolves with the status of every response read on the socket once `count` arrived, or what arrived by `timeoutMs`.
async function keepAliveExchange(handler, { headers, first, second, count = 2, timeoutMs = 5000 }) {
  const server = http.createServer((req, res) => { Promise.resolve(handler(req, res)).catch(() => res.destroy()); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const socket = net.connect(server.address().port, "127.0.0.1");
  let received = "";
  const statuses = () => [...received.matchAll(/HTTP\/1\.1 (\d{3})/g)].map(match => Number(match[1]));
  try {
    await new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
    const done = new Promise(resolve => {
      const timer = setTimeout(resolve, timeoutMs);
      socket.on("data", chunk => {
        const before = statuses().length;
        received += chunk;
        if (before === 0 && statuses().length === 1 && second) {
          const body = Buffer.from(second.body || "");
          socket.write(head(second.method, second.url, headers, second.method === "POST" ? body.length : undefined));
          if (body.length) socket.write(body);
        }
        if (statuses().length >= count) { clearTimeout(timer); resolve(); }
      });
      socket.on("close", () => { clearTimeout(timer); resolve(); });
    });
    const body = Buffer.alloc(first.size, 0x20);
    if (first.chunked) {
      // No length up front: the handler finds the body too large only while reading it.
      socket.write(head("POST", first.url, { ...headers, "transfer-encoding": "chunked" }));
      socket.write(`${body.length.toString(16)}\r\n`); socket.write(body); socket.write("\r\n0\r\n\r\n");
    } else {
      socket.write(head("POST", first.url, headers, first.size));
      socket.write(body);
    }
    await done;
    return statuses();
  } finally {
    socket.destroy();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
}

// A client that keeps sending a chunked body after it is refused. Resolves with the status read, whether the server
// closed the connection, and how many body bytes were written before that (or before `limit`).
async function floodAfterRefusal(handler, { headers, url, limit = 8 * 1048576, timeoutMs = 10000 }) {
  const server = http.createServer((req, res) => { Promise.resolve(handler(req, res)).catch(() => res.destroy()); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const socket = net.connect(server.address().port, "127.0.0.1");
  let received = "", closed = false, sent = 0;
  socket.on("data", chunk => { received += chunk; });
  socket.on("error", () => {});
  const ended = new Promise(resolve => socket.once("close", () => { closed = true; resolve(); }));
  try {
    await new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
    socket.write(head("POST", url, { ...headers, "transfer-encoding": "chunked" }));
    const chunk = Buffer.alloc(65536, 0x20), frame = Buffer.concat([Buffer.from("10000\r\n"), chunk, Buffer.from("\r\n")]);
    const stop = Date.now() + timeoutMs;
    // The refusal is read before the flood: cutting the client off resets the connection, which can throw away an answer
    // it had not read yet (seen once locally, 2026-12-24).
    socket.write(frame); sent += chunk.length;
    while (!received && !closed && Date.now() < stop) await new Promise(resolve => setTimeout(resolve, 1));
    while (!closed && sent < limit && Date.now() < stop) {
      sent += chunk.length;
      if (!socket.write(frame)) await Promise.race([new Promise(resolve => socket.once("drain", resolve)), ended]);
    }
    await Promise.race([ended, new Promise(resolve => setTimeout(resolve, 1000))]);
    const status = /HTTP\/1\.1 (\d{3})/.exec(received);
    return { status: status && Number(status[1]), closed, sent };
  } finally {
    socket.destroy();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }
}

module.exports = { keepAliveExchange, floodAfterRefusal };
