// More AI companies, which model does which job, and videos.
import { register } from '../registry.ts';
import { modelRoutes } from '../models/routes.ts';
import { slideRound, tidyVideos, videoRound, videoRoutes } from '../models/video.ts';
import { config } from '../config.ts';

/** The worker starts this about every 20 seconds. While films are being made, it looks more often. */
const films = async () => { for (const end = Date.now() + 16_000; ; ) { const n = await videoRound(); if (config.test || !n || Date.now() > end) return; await new Promise(r => setTimeout(r, 4000)) } };
register({
  // The finished videos are in media storage and saved from there. This is only the list of what was ordered, and drawn pictures that live for minutes.
  skip: ['md_videos', 'md_parts'],
  paths: [[/^web\/videos/, 'sites']], notices: { video_ready: 'A video is ready' }, rounds: { films, 'slide videos': slideRound }, hourly: { 'old videos': tidyVideos },
}, async app => { await modelRoutes(app); await videoRoutes(app) });
