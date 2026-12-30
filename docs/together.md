# Flying together

Up to eight friends in the same place, weather and air, without a server of our own. Nothing of this is loaded, and nothing is sent, until somebody presses "Fly with friends" or opens a friend's link.

## Finding each other

The link ends in `#fly=<code>.<weather>`. What follows a `#` stays in the browser, so not even the web host sees it. The code is 80 random bits. From it come, by HKDF, a topic and an AES-GCM key.

Before two browsers can connect they have to exchange a page of technical data each. This goes over public [Nostr](https://github.com/nostr-protocol/nips/blob/master/01.md) relays: small servers of many operators that pass signed notes on to whoever listens to a topic. The notes are of a kind that relays do not store (20000 to 29999), signed with a key made for this visit, and their content is encrypted. A relay learns the random topic, the internet address of whoever connects, and when; not the code, the names, the place, or what the friends' addresses are.

Five relays are used at a time, always the first ones of the same list that answer (`src/net/nostr.ts`), so that everybody meets on the same ones. One in common is enough. A relay that refuses or stays silent rests for a while and the next takes its place.

Two STUN servers, of Cloudflare and Google, tell a browser its own address on the internet. There is no TURN server that would carry the traffic where a direct connection is impossible, as between two phones on some mobile networks. If a third friend reaches both, his browser passes their data on. If nobody does, the game says so.

## Once connected

Every browser is connected with every other (WebRTC). The connection is encrypted from end to end. As in every direct connection, friends' devices learn each other's internet address; the game says that before one joins.

- **Fast channel**, unordered, nothing is sent twice: 64 bytes about the glider 15 times a second, a few when it stands. Together with the overhead some 2 kB/s to each friend.
- **Sure channel**: name, wing and colours, the place and weather, the thermals, results.

A friend's glider is shown a little later than it flies, just so much that the next message is nearly always there: about 80 ms plus the way on a good line. The delay follows the line slowly. Between two messages the way is a curve through both with the speeds they had, after the last one it goes on for a moment and slows down, and what turns out different fades in without a jump of place or speed. In the tests a circling glider over a line with 200 ms delay, 60 ms of jitter and a tenth of all messages lost stays within 5 cm of its real way (`tests/group.test.ts`).

## The same air

Gusts and the life of the thermals follow from a clock. Everybody measures how far the others' clocks are off, and follows whoever came first. Where thermals stand is worked out from terrain, sun and the colours of the ground, and two devices do not see quite the same colours: so whoever came first also sends his list. Pilots made by the computer stay away while friends are there, and time cannot be sped up.

## What comes in is checked

Whatever a friend's browser sends could be anything. Every message has a fixed form, is measured and cut to sensible values, and is dropped if it makes no sense or comes too often; names are cut to 14 letters, digits and plain signs and are never treated as HTML. A game of another version is left alone.

## Trying it on one computer

On `localhost`, `localStorage['aufwind.signal'] = 'local'` lets tabs of one browser find each other without relays, and a number uses a relay on that port.
