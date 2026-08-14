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
