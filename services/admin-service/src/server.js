'use strict';
process.env.SERVICE_NAME = process.env.SERVICE_NAME || 'raid-admin-service';
const { runService } = require('@ar-raid/shared');
const { start } = require('./app');

runService('admin-service', start, 3025);
