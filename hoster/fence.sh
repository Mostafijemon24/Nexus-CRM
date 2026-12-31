#!/bin/sh
# A fence around the WordPress sites. It runs in the network of the server itself and lets the sites reach the internet, but not the server, not other containers, not other private networks and not the information service of the data centre.
# The rules are put in again every minute, because Docker and firewalls sometimes clear them. A list is always replaced as a whole, so there is no moment without it, and an older one does not stay after an update.
set -u
NET="${HOSTER_NET:-10.213}.0.0/16"; VIDEO="${VIDEO_NET:-10.213.47}.0/27"
case "$NET$VIDEO" in *[!0-9./]*) echo "HOSTER_NET or VIDEO_NET is not right" >&2; exit 1;; esac
rules() {
  # From a site to somewhere else. The video server and the CRM may have a network inside the same range: it is not a site, and no site reaches it.
  cat <<R
*filter
:NEXUS-OUT - [0:0]
:NEXUS-IN - [0:0]
-A NEXUS-OUT -m conntrack --ctstate RELATED,ESTABLISHED -j RETURN
-A NEXUS-OUT -s $VIDEO -j RETURN
-A NEXUS-OUT -d $VIDEO -j DROP
-A NEXUS-OUT -d $NET -j RETURN
R
  # Names of websites: the name server of a data centre often has a private address.
  for p in udp tcp; do echo "-A NEXUS-OUT -p $p --dport 53 -j RETURN"; done
  # The own public address of this server, when it leads back to the front door (ports 80 and 443).
  for p in 80 443; do echo "-A NEXUS-OUT -p tcp -m conntrack --ctstate DNAT --ctorigdstport $p -j RETURN"; done
  for d in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 198.18.0.0/15 224.0.0.0/4; do echo "-A NEXUS-OUT -d $d -j DROP"; done
  # No sending of mail past the CRM. From a site to the server itself: only what a visitor from the internet may also open.
  cat <<R
-A NEXUS-OUT -p tcp --dport 25 -j DROP
-A NEXUS-IN -m conntrack --ctstate RELATED,ESTABLISHED -j RETURN
-A NEXUS-IN -s $VIDEO -j RETURN
-A NEXUS-IN -p tcp -m multiport --dports 53,80,443 -j RETURN
-A NEXUS-IN -p udp --dport 53 -j RETURN
-A NEXUS-IN -j DROP
COMMIT
R
}
fence() {
  iptables -N DOCKER-USER 2>/dev/null || true
  rules | iptables-restore -n || return 1
  iptables -C DOCKER-USER -s "$NET" -j NEXUS-OUT 2>/dev/null || iptables -I DOCKER-USER -s "$NET" -j NEXUS-OUT || return 1
  iptables -C INPUT -s "$NET" -j NEXUS-IN 2>/dev/null || iptables -I INPUT -s "$NET" -j NEXUS-IN
}
clear() { iptables -D DOCKER-USER -s "$NET" -j NEXUS-OUT; iptables -D INPUT -s "$NET" -j NEXUS-IN; for c in NEXUS-OUT NEXUS-IN; do iptables -F "$c"; iptables -X "$c"; done; }
[ "${1:-}" = rules ] && { rules; exit 0; }
[ "${1:-}" = off ] && { clear 2>/dev/null; exit 0; }
while :; do fence || echo "The fence could not be put up" >&2; [ "${1:-}" = once ] && exit 0; sleep 60; done
