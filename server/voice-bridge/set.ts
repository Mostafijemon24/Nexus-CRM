// Settings of the sound service. They come from the environment, like all others.
const range = /^(\d{4,5})-(\d{4,5})$/.exec(process.env.VOICE_UDP || '40000-40119')!;
export const voice = {
  port: Number(process.env.VOICE_PORT || 3100), ports: [Number(range?.[1] || 40000), Number(range?.[2] || 40119)] as [number, number],
  /** The address of this server on the internet. Empty: the addresses of its network cards are used. */
  ip: process.env.VOICE_IP || '', bind: process.env.VOICE_BIND || '', v6: process.env.VOICE_IPV6 === 'on', most: Number(process.env.VOICE_CALLS || 20),
};
