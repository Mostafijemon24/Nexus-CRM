#!/bin/sh
# A fence around the WordPress sites. It runs in the network of the server itself and lets the sites reach the internet, but not the server, not other containers, not other private networks and not the information service of the data centre.
# The rules are put in again every minute, because Docker and firewalls sometimes clear them.
set -u
NET="${HOSTER_NET:-10.213}.0.0/16"
case "$NET" in *[!0-9./]*) echo "HOSTER_NET is not right" >&2; exit 1;; esac
rule() { iptables -C "$@" 2>/dev/null || iptables -A "$@"; }
chain() {
  iptables -N "$1" 2>/dev/null || true
  rule "$1" -m conntrack --ctstate RELATED,ESTABLISHED -j RETURN
}
fence() {
  iptables -N DOCKER-USER 2>/dev/null || true
  # From a site to somewhere else.
  chain NEXUS-OUT
  rule NEXUS-OUT -d "$NET" -j RETURN
  # Names of websites: the name server of a data centre often has a private address.
  for p in udp tcp; do rule NEXUS-OUT -p $p --dport 53 -j RETURN; done
  # The own public address of this server, when it leads back to the front door (ports 80 and 443).
  rule NEXUS-OUT -p tcp -m conntrack --ctstate DNAT --ctorigdstport 80 -j RETURN
  rule NEXUS-OUT -p tcp -m conntrack --ctstate DNAT --ctorigdstport 443 -j RETURN
  for d in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10 127.0.0.0/8; do rule NEXUS-OUT -d "$d" -j DROP; done
  # No sending of mail past the CRM.
  rule NEXUS-OUT -p tcp --dport 25 -j DROP
  iptables -C DOCKER-USER -s "$NET" -j NEXUS-OUT 2>/dev/null || iptables -I DOCKER-USER -s "$NET" -j NEXUS-OUT
  # From a site to the server itself: only what a visitor from the internet may also open.
  chain NEXUS-IN
  rule NEXUS-IN -p tcp -m multiport --dports 53,80,443 -j RETURN
  rule NEXUS-IN -p udp --dport 53 -j RETURN
  rule NEXUS-IN -j DROP
  iptables -C INPUT -s "$NET" -j NEXUS-IN 2>/dev/null || iptables -I INPUT -s "$NET" -j NEXUS-IN
}
clear() { iptables -D DOCKER-USER -s "$NET" -j NEXUS-OUT; iptables -D INPUT -s "$NET" -j NEXUS-IN; for c in NEXUS-OUT NEXUS-IN; do iptables -F "$c"; iptables -X "$c"; done; }
[ "${1:-}" = off ] && { clear 2>/dev/null; exit 0; }
while :; do fence || echo "The fence could not be put up" >&2; [ "${1:-}" = once ] && exit 0; sleep 60; done
