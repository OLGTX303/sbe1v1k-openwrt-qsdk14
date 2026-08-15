# Non-obvious findings

Things that cost real time on this board, recorded so they don't have to be
rediscovered.

## This QSDK tree has no kernel-module packages

`package/kernel/linux/modules/` **does not exist** — every definition sits in
`modules.disabled/`. So there is no `kmod-*` package of any kind, and every
`WARNING: ... has a dependency on 'kmod-X', which does not exist` in the build
log traces back to this.

Consequence: anything that normally arrives as a kmod must be compiled into the
kernel and the package dependency dropped. That is why `firewall4`, `nftables`,
`sing-box`, `libnetfilter-conntrack` and `qca-nss-sfe` all carry dependency
patches here.

## IPQ9574 has no NSS cores

The NSS-cores toolchain (`nssinfo`, `libnl-nss`, `qca-nss-drv`) belongs to
IPQ806x/807x-era parts. `libnl-nss` fails to build with `nss_arch.h: No such
file`. On this SoC the packet engine is the **PPE**: use `ppecfg` (gated
`@TARGET_ipq95xx`) and `ssdk_sh`, with `qca-nss-ppe-vp` / `-ppe-rule` /
`qca-nss-sfe` for acceleration.

## hostapd aborted at startup because netfilter was absent

`nft_init()` opens `mnl_socket_open(NETLINK_NETFILTER)`; with
`# CONFIG_NETFILTER is not set` this returns `EPROTONOSUPPORT`, and `main.c`
treated it as fatal — hostapd exited **before registering its ubus object**.
Symptoms: empty `ubus list | grep hostapd`, no hostapd in `ps`, unused
`/var/run/hostapd-*.conf`, `HOSTAPD_START_FAILED` on every radio, and a ~1 Hz
respawn loop.

The diag script at the time filtered `NFT` out of `logread`, which hid the cause
in every boot log. Don't filter unknown errors.

## PHY LED properties are not parsed on kernel 6.6

`of_phy_led()` reads neither `default-state` nor `active-low`, so both are
silently ignored — the LED keeps its power-on register value while sysfs
cheerfully reports `brightness 0`. `qca808x_led_parse_netdev()` additionally has
no case for `TRIGGER_NETDEV_LINK`, so `mode 'link'` contributes nothing to the
offloaded pattern. Both are patched here.

**Polarity:** the stock `ETH_led_control.sh` writes `0x46` to polarity register
`0x901a` (bit 6 = `QCA808X_LED_ACTIVE_HIGH`) in `all_on()`, which reads as
"active high". On hardware that leaves the LEDs lit whenever the logic says
off; `active-low` is what actually behaves. Measured behaviour beat the
inference from the vendor script.

## The 10G PHY has no LED support at all

The RTL8261N driver in this tree implements no `led_brightness_set`,
`led_hw_control_set` or `led_blink_set`, and SSDK has no Realtek PHY support
either. Its LEDs are unreachable from `/sys/class/leds` and can only be set by
writing MMD 30 registers directly — see `files/etc/init.d/eth-leds`, whose
values come from the stock firmware's `ETH_led_control.sh`.

Ownership must not overlap: eth2 (QCA8081) is driven by the Linux netdev
trigger, eth0/eth1/eth3 by the register script. When both touched eth2, whoever
wrote `LED_CTRL` last won.

## Board identity lives in the ART partition

There is no separate manufacturing partition. The vendor block is inside
`0:ART` (`mmcblk0p20`) in 64-byte NUL-padded slots from `0xf4000`:

| offset | field |
|---|---|
| `0xf4000` | manufacturer |
| `0xf4040` | OUI |
| `0xf4080` | model |
| `0xf40c0` | hardware revision |
| `0xf4140` | **serial number** |
| `0xf4180`+ | per-band SSID / key |
| `0xf4300` | WPS PIN |

`files/usr/libexec/sbe1v1k-vendorinfo` reads only the identity fields — the
credentials in the same block are deliberately not emitted.

## MLO does not steer legacy clients

A Wi-Fi 6 or older client cannot join an MLD; it associates to exactly one link
and, with one SSID across three bands, picks whichever it heard loudest — nearly
always 2.4 GHz. MLO has no mechanism to move it afterwards. Band steering needs
`ieee80211k` + `bss_transition` + `mbo` on each iface plus `usteer`.

## Go toolchain

`geoview` (a passwall2 dependency) needs Go >= 1.25, the tree shipped 1.23.12,
and Go 1.24+ refuses to build with a bootstrap older than 1.22.6 — the chain was
go1.4 -> 1.17.13 -> 1.20.14. A 1.23.12 stage was added between 1.20 and the
target.

## iwinfo has no concept of an MLO link

ath12k registers a single multi-radio wiphy (`phy00`) carrying 2.4/5/6 GHz as
radio indices — that is what allows the three bands to form one MLD. There is
no `phy01` or `phy02`, and the only wireless netdev is `phy00-mld0`.

iwinfo predates this. Consequences, all of which looked like separate bugs:

* `freqlist` is a plain `NL80211_CMD_GET_WIPHY`, so it returns the whole
  wiphy's channels for *every* wifi-device section. The channel analysis page
  built a 2.4, a 5 and a 6 GHz tab per radio — nine tabs instead of three.
* `info` describes one BSS, so all three radios reported the same channel and
  BSSID. The overview showed 6 GHz ch 49 everywhere and no 2.4/5 GHz at all.
* The band each radio actually drives exists only in UCI (`option band`,
  `option radio`, written by `mac80211.uc` from board.json). That is the only
  source available to fix any of the above.

The QSDK section names are `radio0_band0/1/2`, not `radio0/1/2` — querying the
latter silently returns nothing and looks like a broken driver.

## A scan on this board outlives LuCI's RPC deadline

There is no separate scan interface: iwinfo scans on the live AP and sweeps
every channel the wiphy owns (11 + 25 + 59 here). That takes longer than the
20 s at which LuCI aborts an RPC (`rpc.js`: `L.env.rpctimeout ?? 20`), and the
failure is silent — the table simply stays empty.

`ubus call iwinfo scan` from the shell has no such deadline, so the same scan
looks fine from the CLI. Splitting it into `iw scan trigger` (detached) plus
`iw scan dump` (returns the cached BSS table immediately) removes the deadline
entirely.

Also note `iwinfo`'s htmode strings: LuCI strips the prefix with
`/(V)*H[TE]/`, which scans forward and matches the "HT" inside "EHT160",
leaving "E160" → `NaN`. Wi-Fi 7 only; invisible on older hardware.

## ECM does not touch locally terminated traffic

From `frontends/cmn/ecm_ipv4.c`, in the post-routing hook:

    in = dev_get_by_index(&init_net, skb->skb_iif);
    if (unlikely(!in)) {
            /* Locally sourced packets are not processed in ECM. */
            return NF_ACCEPT;
    }

So ECM accelerates *forwarded* flows only. A transparent proxy's two legs are
both local — the client's packet is redirected into a local socket and never
reaches post-routing, and the proxy's outbound connection is locally sourced
and explicitly ignored. passwall2 and ECM therefore coexist: the proxy keeps
working and the direct traffic beside it is offloaded.

The real limitation is narrower: an accelerated flow stops being re-evaluated,
so a connection already established as direct stays direct even if its
destination is later added to a proxy set.

## A package can be in the feed and still be uninstallable

`kmod-qca-nss-ecm-*` was listed by `./scripts/feeds list -r nss` yet absent
from `tmp/.packageinfo`, so nothing could select it and `make defconfig`
silently skipped it. The package had never been installed into
`package/feeds/nss`. `./scripts/feeds install -p nss qca-nss-ecm` fixes it.

Worth checking `tmp/.packageinfo` before concluding a dependency is at fault.
And once it builds, check the generated `.ipk` control file too: a dependency
whose condition is false in the metadata was still emitted into `Depends:`,
which failed only at image install time.

## passwall2 needs nohup, which busybox may not provide

`utils.sh` and `monitor.sh` start the proxy core with `nohup ${cmd} &`.
`CONFIG_BUSYBOX_CONFIG_NOHUP` is unset in this tree and nothing else supplies
the applet, so the core never started and the client proxy did nothing. The
package's own `LUCI_DEPENDS` asks for `coreutils-nohup`, `coreutils-base64`
and `coreutils-timeout`; honour them.

Everything else it needs was already present, including the nftables tproxy
stack. Note the target `config-6.6` fragment shows `NF_TPROXY_IPV4` as unset
while the *built* kernel config has it `=y` — Kconfig selects it from
`NFT_TPROXY`. Read the built config, not the fragment.
