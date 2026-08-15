define Device/askey_sbe1v1k
	$(call Device/FitImage)
	$(call Device/EmmcImage)
	DEVICE_VENDOR := Askey
	DEVICE_MODEL := SBE1V1K
	DEVICE_ALT0_VENDOR := Askey
	DEVICE_ALT0_MODEL := RTQ7300T
	DEVICE_ALT1_VENDOR := Spectrum
	DEVICE_ALT1_MODEL := SBE1V1K
	DEVICE_DTS_CONFIG := config-1
	KERNEL_LOADADDR := 0x42080000
	SOC := ipq9570
	SYSUPGRADE_CONTROL_TEXT := SBE1V1K QSDK14 CMA DMA rebuilt NSS SSDK no gpio-hotplug wifi-boardid led-polarity nft-fix mlo led-act ht160-320 txpower fan-led fancurve-ui firewall ppe-tools ppe-accel ethled shellcrash passwall2-off serial lan192.168.2 bandsteer eth2led-activelow ethmac overlay-f2fs-fix mlostatus chananalysis scanfix joinscan perband nohup cpuperf mlomenu ecm v79
	DEVICE_PACKAGES := ath12k-firmware-qcn9274 -kmod-gpio-button-hotplug \
		kmod-qca-ssdk-nohnat kmod-qca-nss-debug \
		kmod-qca-nss-ppe kmod-qca-nss-dp \
		firewall4 nftables-json luci-app-firewall \
		qca-ssdk-shell ppecfg \
		kmod-qca-nss-ppe-vp kmod-qca-nss-ppe-rule kmod-qca-nss-sfe \
		kmod-qca-nss-ecm-standard \
		luci-app-passwall2 \
		coreutils-nohup coreutils-base64 coreutils-timeout \
		-dnsmasq dnsmasq-full \
		usteer \
		mkf2fs f2fsck block-mount
endef
TARGET_DEVICES += askey_sbe1v1k
