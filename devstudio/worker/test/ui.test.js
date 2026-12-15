import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {Script} from "node:vm";
const pages=new URL("../../pages/",import.meta.url);
const [dashboard,login,css,app,headers]=await Promise.all(["index.html","login.html","app.css","app.js","_headers"].map(name=>readFile(new URL(name,pages),"utf8")));
test("dashboard exposes all planned workspace modules and environment markers",()=>{for(const page of ["dashboard","android","website","build","code","ai","backup","security","activity"]){assert.match(dashboard,new RegExp('data-page="'+page+'"'));assert.match(dashboard,new RegExp('data-view="'+page+'"'))}assert.match(dashboard,/DEVELOPMENT/);assert.match(dashboard,/Production tetap terkunci/);assert.match(dashboard,/com\.palapa\.toserba\.group/);assert.match(dashboard,/<script src="\/app\.js" defer><\/script>/)});
test("dashboard validates server session and sends CSRF token on logout",()=>{assert.match(app,/fetch\("\/whoami"/);assert.match(app,/csrf_token/);assert.match(app,/fetch\("\/logout"/);assert.match(app,/x-csrf-token/);assert.match(app,/location\.replace\("\/login"\)/)});
test("login retains Firebase Auth and owner identity recovery flow",()=>{assert.match(login,/id="login-form"/);assert.match(login,/id="username"/);assert.match(login,/id="password"/);assert.match(login,/id="toggle-password"/);assert.match(login,/id="forgot-password"/);assert.match(login,/sendPasswordResetEmail/);assert.match(login,/signInWithEmailAndPassword/);assert.match(login,/firnanda\.bagus01@gmail\.com/);assert.match(login,/verifyBeforeUpdateEmail/);assert.match(login,/fetch\("\/session"/);assert.match(login,/__FIREBASE_PROJECT_ID__/)});
test("dashboard CSP allows same-origin assets but not inline scripts or external connections",()=>{assert.match(dashboard,/href="\/app\.css"/);assert.match(css,/prefers-reduced-motion/);assert.match(headers,/script-src 'self'/);assert.match(headers,/connect-src 'self'/);assert.doesNotMatch(headers,/script-src[^\n]*unsafe-inline/);assert.doesNotMatch(headers,/connect-src[^\n]*https?:/)});

test("dashboard JavaScript parses without syntax errors",()=>{assert.doesNotThrow(()=>new Script(app))});
