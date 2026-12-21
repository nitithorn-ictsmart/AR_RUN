'use strict';
process.env.SERVICE_NAME = process.env.SERVICE_NAME || 'raid-attack-service';
const { runService } = require('@ar-raid/shared');
const { start } = require('./app');

runService('attack-service', start, 3023);
