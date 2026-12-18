/**
 * Mirage v2.0.0 — 运行时注入器（Chrome DevTools Protocol · 零依赖稳定版）
 * ---------------------------------------------------------------------------
 * 用途：把观测台皮肤稳定注入正在运行的 ChatGPT 桌面端 / Codex 混合渲染进程，
 *       不修改任何安装文件，完整可逆。
 *
 * 特性：
 *   - 绕过页面 CSP（直接通过 CDP Runtime.evaluate 执行，不依赖页面内 eval）。
 *   - 自带轻量 RFC 6455 WebSocket 客户端，兼容 Node 18/20/22+（无需 npm install ws）。
 *   - 自动识别新版 ChatGPT 桌面端 + Codex 混合主窗口（排除 devtools / 弹窗）。
 *   - 完整可逆：--off 会调用 MirageBridge.unmount() 并移除 style，还原原生界面。
 *
 * 用法：
 *   node inject.js --list                列出可注入的页面
 *   node inject.js --on                  注入（自动匹配 ChatGPT / Codex 主窗口）
 *   node inject.js --on --body=terra     指定默认天体
 *   node inject.js --verify              检查当前宿主注入状态与粒子引擎健康度
 *   node inject.js --off                 一键无痕还原
 */
const fs = require("fs");
const path = require("path");
const http = require("http");
const net = require("net");
const crypto = require("crypto");

const portArg = process.argv.find((a) => a.startsWith("--port="));
const PORT = Number((portArg && portArg.split("=")[1]) || process.env.MIRAGE_CDP_PORT || 9222);
const HOST = "127.0.0.1";
const ASSETS = path.join(__dirname, "assets");
const STYLE_ID = "mirage-v18-glass";

function readAsset(name) {
  return fs.readFileSync(path.join(ASSETS, name), "utf8");
}

function readEndpoint(endpoint) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: HOST, port: PORT, path: endpoint, timeout: 4000 }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        try { resolve(JSON.parse(body)); }
        catch (e) { reject(new Error("CDP " + endpoint + " 解析失败: " + e.message)); }
      });
    });
    req.on("timeout", () => { req.destroy(); reject(new Error("连接 CDP " + PORT + " 端口超时")); });
    req.on("error", (e) => reject(new Error("无法连接 CDP " + PORT + " 端口: " + e.message)));
  });
}

// The browser endpoint survives a renderer reload and changes on a cold start.
// Store only its digest, never the debugging URL, title or account data.
const runtime = path.join(__dirname,"work");
const pausePath = path.join(runtime,"manual-off-"+PORT+".json");
async function sessionKey() {
  const {webSocketDebuggerUrl} = await readEndpoint("/json/version");
  if (!webSocketDebuggerUrl || !/\/devtools\/browser\/[\w-]+$/.test(webSocketDebuggerUrl))
    throw Error("无法确认本次应用会话，未执行自动操作。");
  return crypto.createHash("sha256").update(new URL(webSocketDebuggerUrl).pathname).digest("hex");
}
async function pausedForSession() {
  if (!fs.existsSync(pausePath)) return false;
  const key = await sessionKey();
  if (!fs.existsSync(pausePath)) return false;
  return JSON.parse(fs.readFileSync(pausePath,"utf8")).session === key;
}

// Serialize automatic and manual writes. Recheck the pause after acquiring
// the lock so a stale --verify cannot undo a concurrent manual removal.
async function acquireWriteLock() {
  fs.mkdirSync(runtime,{recursive:true});
  const file = path.join(runtime,"inject-"+PORT+".lock");
  const deadline = Date.now()+7500;
  for (;;) {
    try {
      fs.writeFileSync(file,String(process.pid),{flag:"wx"});
      return () => fs.rmSync(file,{force:true});
    } catch(e) {
      if(e.code!=="EEXIST") throw e;
      try {
        const owner = Number(fs.readFileSync(file,"utf8"));
        if (owner > 0) process.kill(owner,0); // existence check only
      } catch(err) {
        if(err.code==="ESRCH") fs.rmSync(file,{force:true});
        if(err.code==="ENOENT" || err.code==="ESRCH") continue;
      }
      if(Date.now()>=deadline) throw Error("Mirage 正在切换，请稍后再试。");
      await new Promise(resolve=>setTimeout(resolve,100));
    }
  }
}

function targetKind(target) {
  if (!target.webSocketDebuggerUrl || !["page","webview","iframe"].includes(target.type)) return null;
  try {
    const url=new URL(target.url);
    if(url.protocol==="app:" && url.pathname==="/index.html")return "desktop";
    if(["https:","http:"].includes(url.protocol) && ["chatgpt.com","chat.openai.com"].includes(url.hostname) &&
       !/^\/(?:api|auth|login|logout|oauth|cdn-cgi|codex\/purchase)(?:\/|$)/i.test(url.pathname) &&
       url.searchParams.get("prewarm")!=="true")return "chat";
  } catch (_) {}
  return null;
}
function pickTargets(targets,want) {
  return targets.filter(t=>targetKind(t))
    .filter(t=>!want || t.id===want || (t.title||"").includes(want) || (t.url||"").includes(want))
    .sort((a,b)=>Number(targetKind(b)==="desktop")-Number(targetKind(a)==="desktop"));
}
function pageExpression(fn,...args) {
  return "("+fn.toString()+")("+args.map(a=>JSON.stringify(a)).join(",")+")";
}

/* 零依赖 WebSocket 客户端（若全局 WebSocket 存在则优先用原生，否则自动降级到 net+crypto） */
function connectCDP(wsUrl) {
  if (typeof global.WebSocket === "function") {
    return new Promise((resolve, reject) => {
      const ws = new global.WebSocket(wsUrl);
      const pending = new Map();
      let seq = 0;
      const timer = setTimeout(() => { ws.close(); reject(new Error("CDP 连接超时")); }, 8000);
      ws.onclose = () => {
        clearTimeout(timer);
        reject(new Error("CDP 连接已关闭"));
        for(const p of pending.values()) p.rej(new Error("页面已关闭或正在切换"));
        pending.clear();
      };
      ws.onopen = () => {
        clearTimeout(timer);
        resolve({
          send(method, params) {
            return new Promise((res, rej) => {
              const id = ++seq;
              pending.set(id, { res, rej });
              ws.send(JSON.stringify({ id, method, params }));
            });
          },
          close() { try { ws.close(); } catch (_) {} }
        });
      };
      ws.onerror = () => { clearTimeout(timer); reject(new Error("无法连接 CDP：" + wsUrl)); };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id && pending.has(msg.id)) {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) p.rej(new Error(msg.error.message || "CDP error"));
          else p.res(msg.result);
        }
      };
    });
  }

  return new Promise((resolve, reject) => {
    const u = new URL(wsUrl);
    const key = crypto.randomBytes(16).toString("base64");
    const sock = net.createConnection({ host: u.hostname, port: Number(u.port || 9222) });
    const pending = new Map();
    let seq = 0;
    let upgraded = false;
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => { sock.destroy(); reject(new Error("CDP 连接超时")); }, 8000);

    function sendFrame(text, opcode = 0x1) {
      const payload = Buffer.from(text, "utf8");
      const mask = crypto.randomBytes(4);
      let header;
      if (payload.length < 126) {
        header = Buffer.alloc(6);
        header[0] = 0x80 | opcode;
        header[1] = 0x80 | payload.length;
        mask.copy(header, 2);
      } else if (payload.length < 65536) {
        header = Buffer.alloc(8);
        header[0] = 0x80 | opcode;
        header[1] = 0x80 | 126;
        header.writeUInt16BE(payload.length, 2);
        mask.copy(header, 4);
      } else {
        header = Buffer.alloc(14);
        header[0] = 0x80 | opcode;
        header[1] = 0x80 | 127;
        header.writeBigUInt64BE(BigInt(payload.length), 2);
        mask.copy(header, 10);
      }
      const masked = Buffer.allocUnsafe(payload.length);
      for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
      sock.write(Buffer.concat([header, masked]));
    }

    function drainFrames() {
      while (buf.length >= 2) {
        const b0 = buf[0], b1 = buf[1];
        const opcode = b0 & 0x0f;
        let len = b1 & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        if (buf.length < off + len) return;
        const data = buf.subarray(off, off + len);
        buf = buf.subarray(off + len);
        if (opcode === 0x8) { sock.end(); return; }
        if (opcode === 0x9) { sendFrame(data.toString("utf8"), 0xA); continue; } // ping -> pong
        if (opcode === 0x1 || opcode === 0x0) {
          try {
            const msg = JSON.parse(data.toString("utf8"));
            if (msg.id && pending.has(msg.id)) {
              const p = pending.get(msg.id);
              pending.delete(msg.id);
              if (msg.error) p.rej(new Error(msg.error.message || "CDP error"));
              else p.res(msg.result);
            }
          } catch (_) {}
        }
      }
    }

    sock.on("connect", () => {
      sock.write(
        `GET ${u.pathname}${u.search} HTTP/1.1\r\n` +
        `Host: ${u.host}\r\n` +
        `Upgrade: websocket\r\n` +
        `Connection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key}\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`
      );
    });

    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const idx = buf.indexOf("\r\n\r\n");
        if (idx === -1) return;
        upgraded = true;
        clearTimeout(timer);
        buf = buf.subarray(idx + 4);
        resolve({
          send(method, params) {
            return new Promise((res, rej) => {
              const id = ++seq;
              pending.set(id, { res, rej });
              sendFrame(JSON.stringify({ id, method, params }));
            });
          },
          close() { try { sock.end(); } catch (_) {} }
        });
      }
      if (upgraded && buf.length) drainFrames();
    });

    sock.on("error", (e) => { clearTimeout(timer); reject(new Error("CDP Socket 错误: " + e.message)); });
  });
}

async function evaluate(client, expression) {
  let timeout;
  const r = await Promise.race([client.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: false,
    userGesture: false
  }),new Promise((_,reject)=>{
    timeout=setTimeout(()=>reject(Error("页面响应超时")),6000);
  })]).finally(()=>clearTimeout(timeout));
  if (r && r.exceptionDetails) {
    const desc = (r.exceptionDetails.exception && r.exceptionDetails.exception.description) ||
                 r.exceptionDetails.text || "unknown";
    throw new Error("页面执行异常：" + desc);
  }
  return r && r.result ? r.result.value : undefined;
}

async function main() {
  const argv=process.argv.slice(2);
  const opt=name=>argv.find(a=>a.startsWith("--"+name+"="))?.slice(name.length+3);
  const has=name=>argv.includes("--"+name);
  const mode=has("off")?"off":has("verify")?"verify":has("on")?"on":null;
  if(!mode && !has("list")){console.log("用法：node inject.js --list | --on [--body=terra] | --verify | --off");return;}
  const bodyOpt=opt("body")||opt("b");
  if(bodyOpt && !["luna","terra","sun","astra","omni"].includes(bodyOpt)){
    throw new Error("未知天体：" + bodyOpt + "（可选 luna / terra / sun / astra / omni）");
  }
  const targets=await readEndpoint("/json/list");
  if(has("list")){
    targets.forEach(t=>console.log([t.type,JSON.stringify(t.title),t.url,targetKind(t)||"非聊天界面：跳过"].join(" | ")));
    return;
  }
  const selected=pickTargets(targets,opt("title"));
  if(!selected.length)throw new Error("没有找到可注入的 Codex / ChatGPT 聊天界面，请确认 " + PORT + " 端口和目标页面。");
  // Verification must not read the gap between unmount and remount.
  const release = await acquireWriteLock();
  try {
    if(mode==="off") {
      const session = await sessionKey();
      const tmp = pausePath+"."+process.pid+".tmp";
      fs.writeFileSync(tmp,JSON.stringify({session}));
      fs.renameSync(tmp,pausePath);
    } else if ((has("watch") || mode==="verify") && await pausedForSession()) {
      console.log("手动暂停",JSON.stringify({paused:true}));
      return;
    }
    await processTargets(selected,targets,mode,opt);
    if(mode==="on" && !process.exitCode) fs.rmSync(pausePath,{force:true});
  } finally { release?.(); }
}

// The watcher serves only the packaged film to an explicit desktop playback request.
// Chunks are resumable, bounded by the watch cycle and discarded on cancel.
async function deliverJourney(client, request) {
  const {id,offset}=request;
  if (!Number.isSafeInteger(id) || !Number.isSafeInteger(offset) || offset<0) return;
  const dest = path.join(ASSETS,"mirage-way-home-echoes.mp4");
  const start=Date.now();
  const send=(pos,total,chunk)=>evaluate(client,pageExpression((ticket,at,size,data)=>
    window.MirageUI?.journey?.receive(ticket,at,size,data),id,pos,total,chunk));
  if(!fs.existsSync(dest)){await send(offset,0,"");return;}
  const handle=fs.openSync(dest,"r");
  try {
    const size=fs.fstatSync(handle).size;
    if(!size || size>95*1024*1024 || offset>=size){await send(offset,0,"");return;}
    const buf=Buffer.allocUnsafe(768*1024);
    for(let pos=offset;pos<size && Date.now()-start<4900;){
      const n=fs.readSync(handle,buf,0,Math.min(size-pos,buf.length),pos);
      if(!n || !(await send(pos,size,buf.toString("base64",0,n)))) break;
      pos+=n;
    }
  } finally {fs.closeSync(handle);}
}

async function processTargets(selected,targets,mode,opt) {
  const assets=mode==="on"?{
    css:readAsset("mirage-observatory-glass.css"),
    engine:readAsset("mirage-astrophysics-engine.js"),
    intro:readAsset("mirage-first-light.js"),
    bridge:readAsset("mirage-codex-bridge.js")
  }:null;
  const bodyArg=opt("body")||opt("b")||"";
  const bootKey=mode==="on"?await sessionKey().catch(()=>null):null;
  let failed=false,processed=0;
  for(const target of selected){
    let client;
    try{
      client=await connectCDP(target.webSocketDebuggerUrl);
      console.log("目标",targetKind(target),target.type);
      const suitable=await evaluate(client,pageExpression(()=>{
        const desktop=location.protocol==="app:"&&location.pathname==="/index.html";
        const chat=!!document.querySelector('[data-codex-composer-root],form[data-thread-find-composer],form[data-type="unified-composer"],#prompt-textarea,[data-message-author-role]');
        return !!document.body&&(desktop||chat||!!document.getElementById("mirage-astrophysics-canvas"));
      }));
      if(!suitable){console.log("跳过：当前尚不是可挂载的聊天界面。");continue;}
      processed++;
      if(mode==="off"){
        const removed=await evaluate(client,pageExpression(styleId=>{
          window.MirageBridge?.unmount();
          document.getElementById(styleId)?.remove();
          // Compatibility with older bridges that left the detached UI global.
          if(!document.getElementById("mirage-astrophysics-canvas")&&!window.__mirageEngine)delete window.MirageUI;
          return {reverted:!document.getElementById("mirage-astrophysics-canvas")&&!document.documentElement.classList.contains("mirage-host-skin"),mounted:!!window.MirageUI};
        },STYLE_ID));
        console.log("还原：",JSON.stringify(removed));
        if(!removed.reverted||removed.mounted)throw Error("旧实例未完整卸载。");
        continue;
      }
      if(mode==="on"){
        const replacing=await evaluate(client,pageExpression((styleId,css,body)=>{
          const active=!!window.MirageUI?.engine?.canvas?.isConnected;
          window.MirageBridge?.unmount();
          document.getElementById(styleId)?.remove();
          const style=document.createElement("style");
          style.id=styleId;style.textContent=css;
          (document.head||document.documentElement).appendChild(style);
          if(body)window.MIRAGE_BODY=body;
          return active;
        },STYLE_ID,assets.css,bodyArg));
        await evaluate(client,assets.engine);
        await evaluate(client,assets.intro);
        await evaluate(client,assets.bridge);
        // Mount the new bridge idempotently, regardless of a stale global UI.
        await evaluate(client,"window.MirageBridge.mount(); true;");
        if(bootKey && targetKind(target)==="desktop")
          await evaluate(client,pageExpression((key,hot)=>window.MirageUI?.intro?.startOnce(key,hot),bootKey,replacing));
      }
      if(mode==="verify" && process.argv.includes("--watch") && targetKind(target)==="desktop") {
        const request=await evaluate(client,"window.MirageUI?.journey?.request() || null");
        if(request) {
          try { await deliverJourney(client,request); }
          catch(e){ console.warn("来时路传输中断",e.message); }
        }
      }
      const status=await evaluate(client,pageExpression(styleId=>{
        const ui=window.MirageBridge?.getState?.()||window.MirageUI;
        const canvas=document.getElementById("mirage-astrophysics-canvas");
        return {
          mounted:!!(ui?.engine?.canvas===canvas&&canvas?.isConnected),
          hasStyle:!!document.getElementById(styleId),
          hasV18Class:document.documentElement.classList.contains("mirage-v18"),
          hasHostSkin:document.documentElement.classList.contains("mirage-host-skin"),
          hasCanvas:!!canvas,
          body:ui?.prefs?.body||null,modelVersion:ui?.prefs?.modelVersion||null,quality:ui?.prefs?.quality||null,
          diagnostics:ui?.getDiagnostics?.()||null
        };
      },STYLE_ID));
      console.log(mode==="on"?"结果：":"状态：",JSON.stringify(status));
      if(!status.mounted||!status.hasStyle||!status.hasV18Class||!status.hasHostSkin||!status.hasCanvas)
        throw new Error("挂载状态不完整（不能把残留的 MirageUI 当作成功）。");
    }catch(error){failed=true;console.error("目标失败：",target.id,error.message||String(error));}
    finally{client?.close();}
  }
  const skipped=targets.filter(t=>!targetKind(t));
  if(skipped.length)console.log("已排除非聊天目标",skipped.length);
  if(!processed)throw Error("没有可校验或挂载的聊天内容。");
  if(failed)process.exitCode=1;
}
main().catch(e=>{console.error(String(e.message||e));process.exitCode=1;});
