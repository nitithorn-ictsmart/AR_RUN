'use strict';
const jwt = require('jsonwebtoken');
const { config } = require('./config');
const { HttpError } = require('./http-error');
const { normalizeAvatar } = require('./avatar');

const ISSUER = 'ar-raid';

function signToken(emp) {
  return jwt.sign(
    // av = ตัวละครของผู้เล่น (admin ไม่มี)
    { sub: String(emp.id), code: emp.employee_code, name: emp.display_name, role: emp.role, ...(emp.avatar ? { av: emp.avatar } : {}) },
    config.jwt.secret,
    { expiresIn: config.jwt.expiresIn, issuer: ISSUER, algorithm: 'HS256' },
  );
}

function verifyToken(token) {
  const p = jwt.verify(token, config.jwt.secret, { issuer: ISSUER, algorithms: ['HS256'] });
  return { id: Number(p.sub), code: p.code, name: p.name, role: p.role, avatar: normalizeAvatar(p.av) };
}

function bearer(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}

// requireAuth() = ผู้เล่นทุกคน, requireAuth('admin') = เฉพาะ admin
function requireAuth(role) {
  return (req, _res, next) => {
    const token = bearer(req);
    if (!token) return next(new HttpError(401, 'unauthorized', 'กรุณาเข้าสู่ระบบ'));
    try {
      req.user = verifyToken(token);
    } catch {
      return next(new HttpError(401, 'invalid_token', 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่'));
    }
    if (role && req.user.role !== role) return next(new HttpError(403, 'forbidden', 'ไม่มีสิทธิ์'));
    next();
  };
}

module.exports = { signToken, verifyToken, requireAuth, bearer };
