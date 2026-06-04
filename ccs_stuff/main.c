// join hotspot, open a plain tcp socket to the laptop, send a test message
// reuses connectToAccessPoint() from lab 4. no tls = just don't call tls_connect/set_time

#include <stdio.h>
#include <stdint.h>
#include <string.h>

#include "simplelink.h"

#include "hw_types.h"
#include "hw_ints.h"
#include "rom.h"
#include "rom_map.h"
#include "interrupt.h"
#include "prcm.h"
#include "utils.h"
#include "uart.h"

#include "pinmux.h"
#include "gpio_if.h"
#include "common.h"
#include "uart_if.h"
#include "utils/network_utils.h"

// laptop's ip on the hotspot. find it with ipconfig on windows
#define LAPTOP_IP_OCT0   10
#define LAPTOP_IP_OCT1   0
#define LAPTOP_IP_OCT2   0
#define LAPTOP_IP_OCT3   243     // laptop's IPv4 from ipconfig (Ethernet 3)
#define LAPTOP_TCP_PORT  5050    // same as TCP_PORT in server.js

#if defined(ccs) || defined(gcc)
extern void (* const g_pfnVectors[])(void);
#endif
#if defined(ewarm)
extern uVectorEntry __vector_table;
#endif

static void BoardInit(void);
static int  ConnectToLaptop(void);
static void StreamToLaptop(int sockID);

static void BoardInit(void) {
#ifndef USE_TIRTOS
#if defined(ccs)
    MAP_IntVTableBaseSet((unsigned long)&g_pfnVectors[0]);
#endif
#if defined(ewarm)
    MAP_IntVTableBaseSet((unsigned long)&__vector_table);
#endif
#endif
    MAP_IntMasterEnable();
    MAP_IntEnable(FAULT_SYSTICK);
    PRCMCC3200MCUInit();
}

// same idea as tls_connect but no dns, no certs, security arg is 0
static int ConnectToLaptop(void) {
    SlSockAddrIn_t addr;
    int sockID;
    long lRetVal;
    unsigned long ip;

    // pack the four octets into one 32-bit value
    ip = ((unsigned long)LAPTOP_IP_OCT0 << 24) |
         ((unsigned long)LAPTOP_IP_OCT1 << 16) |
         ((unsigned long)LAPTOP_IP_OCT2 <<  8) |
         ((unsigned long)LAPTOP_IP_OCT3);

    addr.sin_family = SL_AF_INET;
    addr.sin_port = sl_Htons((unsigned short)LAPTOP_TCP_PORT);
    addr.sin_addr.s_addr = sl_Htonl(ip);

    sockID = sl_Socket(SL_AF_INET, SL_SOCK_STREAM, 0);  // 0 = plain tcp
    if (sockID < 0) {
        UART_PRINT("socket failed (%d)\n\r", sockID);
        return sockID;
    }

    lRetVal = sl_Connect(sockID, (SlSockAddr_t *)&addr, sizeof(addr));
    if (lRetVal < 0) {
        UART_PRINT("connect failed (%d)\n\r", (int)lRetVal);
        sl_Close(sockID);
        return (int)lRetVal;
    }

    return sockID;
}

// stream a dummy level sweep (0..100..0) up to the laptop, and read back any
// control commands the dashboard sends down. returns when the link drops
// (sl_Send fails) so main() can reconnect instead of freezing forever.
// real audio sampling replaces the sweep later; for now this is the dummy data.
static void StreamToLaptop(int sockID) {
    SlSockNonblocking_t nb;
    int level = 0;
    int dir = 2;
    char rxbuf[64];

    // make recv non-blocking so the sweep keeps running when no command
    // is waiting (sl_Recv then returns SL_EAGAIN instead of blocking)
    nb.NonblockingEnabled = 1;
    sl_SetSockOpt(sockID, SL_SOL_SOCKET, SL_SO_NONBLOCKING, &nb, sizeof(nb));

    UART_PRINT("streaming dummy levels\n\r");

    while (1) {
        // --- send one level (step 5) ---
        char line[16];
        int n = snprintf(line, sizeof(line), "%d\n", level);
        if (sl_Send(sockID, line, n, 0) < 0) {
            UART_PRINT("send failed - link lost\n\r");
            return;  // let main() reconnect
        }
        level += dir;
        if (level >= 100) { level = 100; dir = -2; }
        if (level <= 0)   { level = 0;   dir =  2; }

        // --- check for a command from the laptop (step 6) ---
        // lines look like "mode:Spectrum", "brightness:50", "color:#22d3ee"
        n = sl_Recv(sockID, rxbuf, sizeof(rxbuf) - 1, 0);
        if (n > 0) {
            rxbuf[n] = '\0';
            UART_PRINT("cmd: %s\n\r", rxbuf);  // later: drive the LEDs here
        }
        // n == SL_EAGAIN (-11) just means nothing waiting - ignore

        MAP_UtilsDelay(1500000);  // ~50ms between sends
    }
}

void main() {
    long lRetVal = -1;
    int sockID;

    BoardInit();
    PinMuxConfig();
    InitTerm();
    ClearTerm();

    UART_PRINT("\n\rwifi + tcp visualizer\n\r");

    // step 2 - join the wifi
    lRetVal = connectToAccessPoint();
    if (lRetVal < 0) {
        UART_PRINT("step 2 failed (%d) - check common.h ssid/key + 2.4ghz\n\r", (int)lRetVal);
        LOOP_FOREVER();
    }
    UART_PRINT("step 2 ok - on the network (ip is on the line above)\n\r");

    // step 4/5/6 - keep a socket to the laptop open and stream levels. if the
    // link drops (sl_Send fails, e.g. a wifi blip), close and reconnect so the
    // dashboard keeps animating instead of freezing on one dropped connection.
    while (1) {
        UART_PRINT("connecting to %d.%d.%d.%d:%d\n\r",
                   LAPTOP_IP_OCT0, LAPTOP_IP_OCT1, LAPTOP_IP_OCT2, LAPTOP_IP_OCT3, LAPTOP_TCP_PORT);
        sockID = ConnectToLaptop();
        if (sockID < 0) {
            UART_PRINT("cant reach laptop - retrying in ~2s\n\r");
            MAP_UtilsDelay(50000000);  // ~2s, then try again
            continue;
        }
        UART_PRINT("socket open\n\r");

        StreamToLaptop(sockID);  // returns only when the link drops

        sl_Close(sockID);
        UART_PRINT("link dropped - reconnecting...\n\r");
    }
}