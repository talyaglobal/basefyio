/**
 * A test server started with `listen(0)` listens on every address. macOS then lets another process listen on
 * 127.0.0.1 with the same port, and that process silently receives the requests: a spec that expected 401 or 200
 * read a 404 from a server of another suite. Listening on 127.0.0.1 makes the second listen fail instead.
 */
const net = require('net');
const listen = net.Server.prototype.listen;
if (!listen.onLoopback) {
  net.Server.prototype.listen = function (...args) {
    if (args[0] === 0 && (args.length === 1 || typeof args[1] === 'function')) {
      // An open handle, not a host name: supertest reads the port right after listen(), and a name is resolved later.
      const handle = net._createServerHandle('127.0.0.1', 0, 4);
      if (typeof handle === 'object') args[0] = handle;
    }
    return listen.apply(this, args);
  };
  net.Server.prototype.listen.onLoopback = true;
}
