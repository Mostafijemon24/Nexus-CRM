// The page builder: parts that are used on many pages, taking designs out and in, and building by chat.
import { register } from '../registry.ts';
import buildChat, { tidyChats } from '../ai/build-chat.ts';
import '../pageb/chat.ts';
import files from '../pageb/files.ts';
import live from '../pageb/live.ts';
import parts from '../pageb/parts.ts';

register({
  parts: { 'Pages and forms': ['page_parts'] }, named: ['page_parts'],
  // What people said to the AI while they built. The result is in the design.
  skip: ['build_chats'], hourly: { 'talks about designs': tidyChats },
}, async app => { for (const f of [buildChat, live, parts, files]) await app.register(f) });
