# Restaurant edition (quick service)

Decided with the owner on 2026-12-27: pay first; takeaway, dine-in (no tables) and car orders; printed kitchen tickets per station, with no kitchen screen; generic ESC/POS network printers (Xprinter, Rongta and similar). Table service, delivery and kitchen screens come later.

## What it adds to the Full edition
- **Order types** on the till: Takeaway, Dine-in, Car (with car details, e.g. "White Patrol 1234"). Each order gets an **order number** printed large on the receipt and the kitchen ticket.
- **Menu options** (modifier groups): for example Size (choose 1: Regular, Large +0.500) and Extras (up to 3: Cheese +0.200 …). Attached to products. The server prices them.
- **Kitchen note** per line ("no onion").
- **Kitchen stations**: each category prints at one station (Grill, Drinks …). After payment the till prints the receipt and one ticket per station with that station's items.
- **Tile menu** on the till: categories as tabs and products as large buttons, since restaurants tap rather than scan.

## Order numbers
Set by the till, so they work offline: a daily counter per device, starting at 1 each business day. With more than one till, the number starts with the till's letter (A12, B7) so two tills never call the same number.

## Printing to network printers
A web page cannot open a connection to a printer's IP address, so a small **PocketAcc Print** helper runs on the counter PC (Windows first):
- listens only on `127.0.0.1`, accepts requests only from `https://*.pocketacc.app` pages, and only forwards to private-network addresses (192.168.x, 10.x, 172.16–31.x) on the printer port;
- needs no internet, so kitchen tickets print during an outage;
- the app renders each ticket as an image (so Arabic prints on printers without Arabic fonts) and sends ESC/POS raster data through the helper.

QZ Tray was considered and rejected: silent printing needs each request signed, signing offline exposes the private key, and self-signed trust is not reliably remembered.

Without the helper, the receipt still prints through the browser's print window, like the Full edition.

Limits of version 1: the till must be a Windows PC (the helper does not run on Android tablets or iPads); one helper per till.

## Build steps
1. Database (migration 40): editions, options, stations, order details. **Done.**
2. Screens: menu options, product options, kitchen stations in Settings, restaurant till (tiles, options, notes, order type, order number), receipt with order number. **Done.**
3. Print helper and ticket printing: ESC/POS raster rendering, kitchen tickets per station, test print, reprint from the sale.
