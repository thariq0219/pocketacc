# User Guide

The user guide is a public web page: **https://pocketacc.app/guide**. The app's **Help** link opens it, in the header or under More on a phone.

Source: `apps/web/public/site/guide.html`. It is plain HTML with no script, so it works with the site's content security policy and prints cleanly (each section starts a new page).

## Contents

1. Getting started: register, approval, your business address, installing on a phone or computer, first settings
2. Simple accounts or Full
3. Simple accounts: daily sales, bills, categories, why suppliers matter
4. Products and stock: add, import, labels, adjustments, negative stock
5. Selling at the POS: cash drawer, items, discounts, payments, printing, end of shift, proformas
6. Returns and voids (credit notes)
7. Customers and credit
8. Suppliers and purchases
9. Selling without internet
10. Staff, roles, devices and screen lock
11. Printing
12. Reports and VAT
13. Your subscription
14. Problems and support

## Keeping it current

Update the guide in the same change as any feature that alters what a user sees or does. Use the same words as the screens (button and menu names from `apps/web/src/i18n/en.ts`).

## Arabic

The screens are English only for now. When Arabic is switched back on, add the Arabic text to the guide the way `site/index.html` does it (`<span lang="en">` / `<span lang="ar">` pairs and a language toggle).

## Training a pilot shop (about 45 minutes)

1. Owner: Settings (business details, VAT, logo, paper size), then add one staff member.
2. Install the app on the till phone or computer from the business address.
3. Full: add or import products; open the drawer; make a cash sale, a card sale and a return; close the drawer.
4. Simple accounts: enter yesterday's totals and two bills (one paid now without a supplier, one unpaid from a supplier).
5. Offline: switch on airplane mode, make a sale, switch it off and watch it sync.
6. Show Reports and the Help link.
