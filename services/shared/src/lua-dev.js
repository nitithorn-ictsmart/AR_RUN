'use strict';
// รัน Lua script ของ Redis บน dev ด้วย fengari (Lua 5.3 ที่เขียนด้วย JS) แล้วผูก redis.call เข้ากับ in-memory store
// ใช้เฉพาะ dev ที่ไม่มี Redis: production ใช้ EVALSHA ของ Redis จริง (ไฟล์ .lua เดียวกัน)
// แปลงค่าแบบเดียวกับ Redis: nil → false, ตัวเลขที่ script คืน → จำนวนเต็ม (ตัดทศนิยม), table → array
const { lua, lauxlib, lualib, to_luastring: S } = require('fengari');

function push(L, v) {
  if (v === null || v === undefined) lua.lua_pushboolean(L, false);
  else if (typeof v === 'number') {
    const n = Math.trunc(v); // fengari ใช้จำนวนเต็ม 32 บิต ค่าที่ใหญ่กว่านั้นส่งเป็น float (ค่าเท่าเดิม)
    if (Math.abs(n) < 2 ** 31) lua.lua_pushinteger(L, n); else lua.lua_pushnumber(L, n);
  }
  else if (Array.isArray(v)) {
    lua.lua_createtable(L, v.length, 0);
    v.forEach((x, i) => { push(L, x); lua.lua_rawseti(L, -2, i + 1); });
  } else lua.lua_pushstring(L, S(String(v)));
}

function toJs(L, i) {
  switch (lua.lua_type(L, i)) {
    case lua.LUA_TNUMBER: return Math.trunc(lua.lua_tonumber(L, i));
    case lua.LUA_TSTRING: return lua.lua_tojsstring(L, i);
    case lua.LUA_TBOOLEAN: return lua.lua_toboolean(L, i) ? 1 : null;
    case lua.LUA_TTABLE: {
      const out = [];
      const idx = lua.lua_absindex(L, i);
      for (let n = 1; ; n++) {
        lua.lua_rawgeti(L, idx, n);
        if (lua.lua_isnil(L, -1)) { lua.lua_pop(L, 1); break; }
        out.push(toJs(L, -1));
        lua.lua_pop(L, 1);
      }
      return out;
    }
    default: return null;
  }
}

function setArray(L, name, arr) {
  lua.lua_createtable(L, arr.length, 0);
  arr.forEach((x, i) => { lua.lua_pushstring(L, S(String(x))); lua.lua_rawseti(L, -2, i + 1); });
  lua.lua_setglobal(L, S(name));
}

function runLua(src, keys, args, call) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  setArray(L, 'KEYS', keys);
  setArray(L, 'ARGV', args);
  lua.lua_newtable(L);
  lua.lua_pushjsfunction(L, (Ls) => {
    const n = lua.lua_gettop(Ls);
    const a = [];
    for (let i = 1; i <= n; i++) a.push(lua.lua_tojsstring(Ls, i));
    let r;
    try { r = call(a[0], a.slice(1)); } catch (err) { return lauxlib.luaL_error(Ls, S(err.message)); }
    push(Ls, r);
    return 1;
  });
  lua.lua_setfield(L, -2, S('call'));
  lua.lua_setglobal(L, S('redis'));
  if (lauxlib.luaL_loadstring(L, S(src)) !== lua.LUA_OK || lua.lua_pcall(L, 0, 1, 0) !== lua.LUA_OK) {
    throw new Error(`Lua error: ${lua.lua_tojsstring(L, -1)}`);
  }
  return toJs(L, -1);
}

module.exports = { runLua };
