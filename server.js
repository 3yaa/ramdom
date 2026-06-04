// laptop side - serves the dashboard, takes raw tcp from the cc3200,
// and pushes the numbers to the browser over websocket

const express = require("express");
const http = require("http");
const os = require("os");
const net = require("net");
const WebSocket = require("ws");

const PORT = 3000; // dashboard (http + websocket)
const TCP_PORT = 5050; // raw tcp from the cc3200

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

let lastLevel = 0; // latest value, so a fresh browser has something to show
let lastLog = 0; // throttle the console so it doesn't flood
let board = null; // the connected CC3200 (or fake board) socket, for step 6

app.get("/", (req, res) => res.send(HTML));

// send a level to every open browser
function broadcast(level) {
	lastLevel = level;
	const msg = JSON.stringify({ type: "audio", level });
	wss.clients.forEach((c) => {
		if (c.readyState === WebSocket.OPEN) c.send(msg);
	});
}

// --- browser side ---
wss.on("connection", (ws) => {
	console.log("[ws] browser connected");
	ws.send(JSON.stringify({ type: "audio", level: lastLevel })); // catch up

	// controls coming back from the dashboard (step 6): forward each one
	// to the board as a simple "setting:value\n" line it can parse
	ws.on("message", (raw) => {
		let msg;
		try {
			msg = JSON.parse(raw.toString());
		} catch {
			return;
		}
		if (msg.type !== "command") return;

		const line = msg.setting + ":" + msg.value + "\n";
		if (board && !board.destroyed) {
			board.write(line);
			console.log("[ws->board] " + line.trim());
		} else {
			console.log("[ws] command (no board connected): " + line.trim());
		}
	});

	ws.on("close", () => console.log("[ws] browser disconnected"));
	ws.on("error", (e) => console.log("[ws] socket error: " + e.message));
});

// --- cc3200 side --- it connects here and sends lines like "42\n"
const tcpServer = net.createServer((socket) => {
	console.log("[tcp] board connected from " + socket.remoteAddress);
	board = socket; // remember it so commands can be sent back down (step 6)
	let buf = "";

	socket.on("data", (chunk) => {
		buf += chunk.toString();
		// tcp glues/splits messages, so we cut on newlines ourselves
		let nl;
		while ((nl = buf.indexOf("\n")) !== -1) {
			const line = buf.slice(0, nl).trim();
			buf = buf.slice(nl + 1);
			if (!line) continue;

			const level = parseInt(line, 10);
			if (Number.isNaN(level)) continue; // ignore non-numbers

			broadcast(Math.max(0, Math.min(100, level)));

			const now = Date.now();
			if (now - lastLog > 500) {
				lastLog = now;
				console.log("[tcp] level " + level);
			}
		}
	});

	socket.on("close", () => {
		if (board === socket) board = null;
		console.log("[tcp] board disconnected");
	});
	socket.on("error", (e) => console.log("[tcp] error " + e.message));
});

tcpServer.listen(TCP_PORT, "0.0.0.0", () => {
	console.log(
		"Raw TCP server listening on port " + TCP_PORT + " (for the CC3200)",
	);
});

server.listen(PORT, "0.0.0.0", () => {
	console.log("Dashboard running. Open one of these in your browser:");
	console.log("  http://localhost:" + PORT);
	const nets = os.networkInterfaces();
	for (const name of Object.keys(nets)) {
		for (const info of nets[name]) {
			if (info.family === "IPv4" && !info.internal) {
				console.log(
					"  http://" +
						info.address +
						":" +
						PORT +
						"   (LAN address, iface " +
						name +
						")",
				);
			}
		}
	}
});

const HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>CC3200 Music Visualizer</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <style>
    /* style the bars with plain CSS so they don't depend on Tailwind's CDN
       finishing its async pass - that was leaving them with no height/colour
       (blanking out) even though JS kept setting their heights */
    #bars { height: 160px; display: flex; align-items: flex-end; gap: 6px; }
    .bar  { flex: 1 1 0; min-width: 0; border-radius: 5px 5px 0 0;
            background: linear-gradient(to top, #10b981, #22d3ee); }
  </style>
</head>
<body class="bg-slate-950 text-slate-100 min-h-screen">
  <div class="max-w-3xl mx-auto px-5 py-8">

    <div class="flex items-center justify-between mb-8">
      <div>
        <h1 class="text-2xl font-bold tracking-tight">Music Visualizer</h1>
        <p class="text-slate-400 text-sm">CC3200 control dashboard</p>
      </div>
      <div class="flex items-center gap-2 rounded-full px-3 py-1 text-sm font-medium bg-slate-800 text-slate-300">
        <span id="statusDot" class="w-2.5 h-2.5 rounded-full bg-slate-500"></span>
        <span id="statusText">Connecting...</span>
      </div>
    </div>

    <div class="rounded-2xl bg-slate-900 border border-slate-800 p-6 mb-6">
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-sm font-semibold uppercase tracking-wider text-slate-400">Live Audio</h2>
        <span id="levelLabel" class="text-2xl font-bold tabular-nums text-emerald-400">0</span>
      </div>
      <div id="bars" class="flex items-end gap-1.5 h-40"></div>
    </div>

    <div class="rounded-2xl bg-slate-900 border border-slate-800 p-6 space-y-6">
      <h2 class="text-sm font-semibold uppercase tracking-wider text-slate-400">Controls</h2>

      <div>
        <label class="block text-sm text-slate-400 mb-2">Mode</label>
        <div id="modes" class="grid grid-cols-2 sm:grid-cols-4 gap-2"></div>
      </div>

      <div>
        <div class="flex justify-between mb-2">
          <label class="text-sm text-slate-400">Brightness</label>
          <span id="brightnessVal" class="text-sm tabular-nums text-slate-300">50</span>
        </div>
        <input id="brightness" type="range" min="0" max="100" value="50" class="w-full accent-emerald-400" />
      </div>

      <div>
        <div class="flex justify-between mb-2">
          <label class="text-sm text-slate-400">Speed</label>
          <span id="speedVal" class="text-sm tabular-nums text-slate-300">50</span>
        </div>
        <input id="speed" type="range" min="0" max="100" value="50" class="w-full accent-emerald-400" />
      </div>

      <div class="flex items-center justify-between">
        <label class="text-sm text-slate-400">Base color</label>
        <div class="flex items-center gap-2">
          <button id="colR" class="h-8 w-8 rounded-md cursor-pointer border border-slate-600" style="background:#ff0000" title="Red"></button>
          <button id="colG" class="h-8 w-8 rounded-md cursor-pointer border border-slate-600" style="background:#00ff00" title="Green"></button>
          <button id="colB" class="h-8 w-8 rounded-md cursor-pointer border border-slate-600" style="background:#0000ff" title="Blue"></button>
          <input id="color" type="color" value="#22d3ee" class="h-9 w-14 rounded bg-transparent cursor-pointer" />
        </div>
      </div>
    </div>

    <p class="text-xs text-slate-600 mt-6">
      Audio comes from the CC3200 over TCP. Controls log on the server for now
      (step 6 wires them up to the board).
    </p>
    <p id="debug" class="text-xs font-mono text-amber-400 mt-2">debug: starting…</p>
  </div>

  <script>
    var NUM_BARS = 16;
    var MODES = ['Spectrum', 'Pulse', 'Solid', 'Rainbow'];

    // build the bars
    var barsEl = document.getElementById('bars');
    var barEls = [];
    for (var i = 0; i < NUM_BARS; i++) {
      var b = document.createElement('div');
      b.className = 'bar';
      b.style.height = '3px';
      barsEl.appendChild(b);
      barEls.push(b);
    }

    // mode buttons
    var modesEl = document.getElementById('modes');
    var activeMode = MODES[0];
    function renderModes() {
      modesEl.innerHTML = '';
      MODES.forEach(function (m) {
        var btn = document.createElement('button');
        btn.textContent = m;
        btn.className = 'rounded-lg px-3 py-2 text-sm font-medium transition ' +
          (m === activeMode ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-300 hover:bg-slate-700');
        btn.onclick = function () { activeMode = m; renderModes(); sendCommand('mode', m); };
        modesEl.appendChild(btn);
      });
    }
    renderModes();

    var brightnessPct = 50;     // drives overall brightness of the bars
    var baseColor = '#22d3ee';  // drives Solid / Pulse colour
    var brightness = document.getElementById('brightness');
    var brightnessVal = document.getElementById('brightnessVal');
    brightness.oninput = function () {
      brightnessVal.textContent = brightness.value;
      brightnessPct = Number(brightness.value);
      sendCommand('brightness', brightnessPct);
    };
    var color = document.getElementById('color');
    color.oninput = function () { baseColor = color.value; sendCommand('color', color.value); };

    // quick R/G/B presets - set the base colour and keep the picker in sync
    function setColor(hex) {
      baseColor = hex;
      color.value = hex;
      sendCommand('color', hex);
    }
    document.getElementById('colR').onclick = function () { setColor('#ff0000'); };
    document.getElementById('colG').onclick = function () { setColor('#00ff00'); };
    document.getElementById('colB').onclick = function () { setColor('#0000ff'); };

    var speed = 50;             // drives how fast the animation shifts
    var speedEl = document.getElementById('speed');
    var speedValEl = document.getElementById('speedVal');
    speedEl.oninput = function () {
      speed = Number(speedEl.value);
      speedValEl.textContent = speedEl.value;
      sendCommand('speed', speed);   // board gets it too (printed in PuTTY)
    };

    // lighten/darken a #rrggbb colour by amt (-1..1) -> "rgb(...)"
    function shade(hex, amt) {
      var n = parseInt(hex.slice(1), 16);
      var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
      function adj(c) { return Math.max(0, Math.min(255, Math.round(c + amt * 255))); }
      return 'rgb(' + adj(r) + ',' + adj(g) + ',' + adj(b) + ')';
    }

    var ws;
    var statusDot = document.getElementById('statusDot');
    var statusText = document.getElementById('statusText');
    var levelLabel = document.getElementById('levelLabel');

    function setStatus(state) {
      if (state === 'open') {
        statusDot.className = 'w-2.5 h-2.5 rounded-full bg-emerald-400';
        statusText.textContent = 'Connected';
      } else if (state === 'connecting') {
        statusDot.className = 'w-2.5 h-2.5 rounded-full bg-amber-400 animate-pulse';
        statusText.textContent = 'Connecting...';
      } else {
        statusDot.className = 'w-2.5 h-2.5 rounded-full bg-rose-500';
        statusText.textContent = 'Disconnected';
      }
    }

    function sendCommand(setting, value) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'command', setting: setting, value: value }));
      }
    }

    // render bars continuously from the latest level, so the animation is
    // smooth and keeps going even if messages arrive in bursts (it no longer
    // depends on a message arriving to redraw)
    var currentLevel = 0;
    var msgCount = 0;
    var BAR_AREA = 160; // px, matches #bars height in the <style> block
    var phase = 0;            // animation phase, advanced by the speed slider
    var lastT = Date.now();

    // each mode draws the same incoming "level" differently. there's no LED
    // yet, so the mode lives here in the browser; the board still receives the
    // "mode:..." command (shown in PuTTY) for when the LED strip is wired up.
    function render() {
      var t = Date.now();
      var dt = t - lastT; lastT = t;
      // advance the phase by elapsed time * speed so changing speed is smooth
      // (no jump). ~0.008/ms at speed 50 matches the old fixed rate; 0 = frozen.
      phase += dt * 0.008 * (speed / 50);

      barsEl.style.opacity = Math.max(0.08, brightnessPct / 100); // brightness slider

      for (var i = 0; i < barEls.length; i++) {
        var bar = barEls[i];
        var h, bg, op = 1;

        if (activeMode === 'Pulse') {
          // every bar pulses together with the level (one big beat)
          h = currentLevel;
          bg = baseColor;
        } else if (activeMode === 'Solid') {
          // full-height block; the whole panel glows brighter with the level
          h = 100;
          bg = baseColor;
          op = 0.15 + 0.85 * (currentLevel / 100);
        } else if (activeMode === 'Rainbow') {
          // spectrum heights, but every bar a moving rainbow hue
          h = currentLevel + Math.sin(phase + i) * 14;
          var hue = (i / barEls.length * 360 + phase * 6) % 360;
          bg = 'hsl(' + hue + ', 90%, 60%)';
        } else {
          // Spectrum (default): per-bar wobble, gradient built from the base colour
          h = currentLevel + Math.sin(phase + i) * 14;
          bg = 'linear-gradient(to top, ' + shade(baseColor, -0.25) + ', ' + shade(baseColor, 0.18) + ')';
        }

        h = Math.max(2, Math.min(100, h));
        bar.style.height = (h / 100 * BAR_AREA) + 'px';
        bar.style.background = bg;
        bar.style.opacity = op;
      }
      requestAnimationFrame(render);
    }
    requestAnimationFrame(render);

    // heartbeat: show msgs/sec + ws state + level right on the page, so we can
    // see what's happening without DevTools. if msgs/s stays high but the bars
    // still vanish, it's a render/css bug; if it drops to 0, the ws dropped.
    var debugEl = document.getElementById('debug');
    setInterval(function () {
      var st = !ws ? 'none'
             : ws.readyState === 0 ? 'connecting'
             : ws.readyState === 1 ? 'OPEN'
             : ws.readyState === 2 ? 'closing'
             : 'CLOSED';
      debugEl.textContent =
        'debug: msgs/s=' + msgCount + '  ws=' + st + '  level=' + currentLevel +
        '  bars=' + barEls.length;
      console.log('[ws] audio msgs in last 1s: ' + msgCount + '  ws=' + st);
      msgCount = 0;
    }, 1000);

    function connect() {
      setStatus('connecting');
      ws = new WebSocket('ws://' + location.host);

      ws.onopen = function () { console.log('[ws] open'); setStatus('open'); };

      ws.onmessage = function (ev) {
        var msg;
        try { msg = JSON.parse(ev.data); } catch (e) { return; }
        if (msg.type === 'audio') {
          currentLevel = msg.level || 0;   // render() draws it on the next frame
          levelLabel.textContent = currentLevel;
          msgCount++;
        }
      };

      ws.onclose = function (ev) {
        console.log('[ws] CLOSED  code=' + ev.code + '  clean=' + ev.wasClean +
                    '  reason=' + (ev.reason || '(none)'));
        setStatus('closed');
        setTimeout(connect, 1500);
      };
      ws.onerror = function () { console.log('[ws] ERROR (a CLOSED line should follow)'); };
    }

    connect();
  </script>
</body>
</html>`;
