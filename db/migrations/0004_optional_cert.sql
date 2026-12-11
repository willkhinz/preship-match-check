-- An order may sell a coin and grade without naming one slab. The cert is then recorded when the
-- evidence is sealed (see db/src/matching.ts). The format check still applies to any cert given.
alter table sell_orders alter column expected_cert drop not null;
