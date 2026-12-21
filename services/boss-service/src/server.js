'use strict';
process.env.SERVICE_NAME = process.env.SERVICE_NAME || 'raid-boss-service';
const { runService } = require('@ar-raid/shared');
const { start } = require('./app');

runService('boss-service', start, 3022);
