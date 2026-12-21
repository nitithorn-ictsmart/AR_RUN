'use strict';
process.env.SERVICE_NAME = process.env.SERVICE_NAME || 'raid-status-service';
const { runService } = require('@ar-raid/shared');
const { start } = require('./app');

runService('raid-status-service', start, 3024);
