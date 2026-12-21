'use strict';
process.env.SERVICE_NAME = process.env.SERVICE_NAME || 'raid-auth-service';
const { runService } = require('@ar-raid/shared');
const { start } = require('./app');

runService('auth-service', start, 3021);
