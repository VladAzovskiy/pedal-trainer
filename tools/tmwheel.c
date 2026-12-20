// Talks to a Thrustmaster wheel base that booted in its generic "FFB Wheel" mode (044f:b65d).
// That mode exposes only steering and a few buttons; Thrustmaster's Windows driver (and the
// Linux hid-thrustmaster driver) ask the base for its model, then send a vendor request that
// makes it re-enumerate in its full mode, which carries the pedal axes.
//
//   tmwheel model            print the base's model reply
//   tmwheel switch <value>   send the mode-switch request (e.g. 0x0005 for T300RS)
//   tmwheel auto             if a base is in generic mode, look up its model and switch it;
//                            silent no-op otherwise (the local server runs this every 2 s)
//
// Build: clang -framework IOKit -framework CoreFoundation -o tmwheel tmwheel.c
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOKitLib.h>
#include <IOKit/IOCFPlugIn.h>
#include <IOKit/usb/IOUSBLib.h>

// Model (u16 at offset 6 of the model reply) -> switch value, from Linux hid-thrustmaster.c.
static const struct { UInt16 model, value; const char *name; } wheels[] = {
	{0x0306, 0x0006, "T150RS"},
	{0x0200, 0x0005, "T300RS (no attachment)"},
	{0x0206, 0x0005, "T300RS"},
	{0x0209, 0x0005, "T300RS (open wheel attachment)"},
	{0x020a, 0x0005, "T300RS (Sparco R383 mod)"},
	{0x0204, 0x0005, "T300 Ferrari Alcantara"},
	{0x0002, 0x0002, "T500RS"},
};

static int quiet = 0;

static IOUSBDeviceInterface **open_wheel(void) {
	CFMutableDictionaryRef match = IOServiceMatching("IOUSBHostDevice");
	int vid = 0x044f, pid = 0xb65d;
	CFDictionarySetValue(match, CFSTR(kUSBVendorID), CFNumberCreate(NULL, kCFNumberIntType, &vid));
	CFDictionarySetValue(match, CFSTR(kUSBProductID), CFNumberCreate(NULL, kCFNumberIntType, &pid));
	io_service_t svc = IOServiceGetMatchingService(kIOMainPortDefault, match);
	if (!svc) { if (quiet) return NULL; fprintf(stderr, "no 044f:b65d device (not in generic mode, or not plugged in)\n"); return NULL; }
	IOCFPlugInInterface **plug = NULL; SInt32 score;
	kern_return_t kr = IOCreatePlugInInterfaceForService(svc, kIOUSBDeviceUserClientTypeID, kIOCFPlugInInterfaceID, &plug, &score);
	IOObjectRelease(svc);
	if (kr || !plug) { fprintf(stderr, "plugin failed: 0x%x\n", kr); return NULL; }
	IOUSBDeviceInterface **dev = NULL;
	(*plug)->QueryInterface(plug, CFUUIDGetUUIDBytes(kIOUSBDeviceInterfaceID), (LPVOID *)&dev);
	(*plug)->Release(plug);
	return dev;
}

static int request(IOUSBDeviceInterface **dev, UInt8 type, UInt8 req, UInt16 value, UInt16 len, UInt8 *buf) {
	IOUSBDevRequest r = { .bmRequestType = type, .bRequest = req, .wValue = value, .wIndex = 0, .wLength = len, .pData = buf };
	kern_return_t kr = (*dev)->DeviceRequest(dev, &r);
	if (kr) {
		// Some macOS versions need the device opened first; retry that way.
		if ((*dev)->USBDeviceOpen(dev) == kIOReturnSuccess) {
			kr = (*dev)->DeviceRequest(dev, &r);
			(*dev)->USBDeviceClose(dev);
		}
	}
	if (kr) { fprintf(stderr, "request failed: 0x%x\n", kr); return -1; }
	return (int)r.wLenDone;
}

int main(int argc, char **argv) {
	if (argc < 2) { fprintf(stderr, "usage: tmwheel model | switch <value> | auto\n"); return 2; }
	quiet = !strcmp(argv[1], "auto");
	IOUSBDeviceInterface **dev = open_wheel();
	if (!dev) return quiet ? 0 : 1;
	if (quiet) {
		UInt8 buf[16] = {0};
		if (request(dev, 0xc1, 73, 0, sizeof buf, buf) < 8) return 1;
		UInt16 model = buf[6] | (buf[7] << 8);
		for (size_t i = 0; i < sizeof wheels / sizeof *wheels; i++) {
			if (wheels[i].model != model) continue;
			// The base drops off the bus as it switches, so the request itself may report an error.
			request(dev, 0x41, 83, wheels[i].value, 0, NULL);
			printf("switched %s (model 0x%04x) to full mode\n", wheels[i].name, model);
			return 0;
		}
		fprintf(stderr, "unknown wheel model 0x%04x; not switching\n", model);
		return 1;
	}
	if (!strcmp(argv[1], "model")) {
		UInt8 buf[16] = {0};
		int n = request(dev, 0xc1, 73, 0, sizeof buf, buf);
		if (n < 0) return 1;
		printf("reply (%d bytes):", n);
		for (int i = 0; i < n; i++) printf(" %02x", buf[i]);
		// hid-thrustmaster reads the model as the little-endian u16 at offset 6.
		if (n >= 8) printf("\nmodel 0x%04x\n", buf[6] | (buf[7] << 8));
		else printf("\n");
	} else if (!strcmp(argv[1], "switch") && argc > 2) {
		UInt16 value = (UInt16)strtol(argv[2], NULL, 0);
		if (request(dev, 0x41, 83, value, 0, NULL) < 0) return 1;
		printf("switch 0x%04x sent; the base should re-enumerate now\n", value);
	} else { fprintf(stderr, "usage: tmwheel model | switch <value>\n"); return 2; }
	(*dev)->Release(dev);
	return 0;
}
