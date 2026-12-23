# Checkout tests

Run the pure pricing and cryptographic helper tests with:

```sh
node --experimental-default-type=module --test tests/checkout-foundation.test.mjs
```

The tests use synthetic prices and the published SimplePay signature test vector only. They do not contact SimplePay, issue invoices, or modify any database.
