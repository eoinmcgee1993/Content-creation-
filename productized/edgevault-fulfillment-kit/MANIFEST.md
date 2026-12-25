# What goes in the zip

The listing promises six Edge Functions, one migration, two reference pages
and the two guides. This file says where each one comes from, because the
functions are not copies kept in this folder — they are the same files the
CRF storefront runs, and a copy here would drift from them silently.

Build the zip from the repository root:

```sh
KIT=productized/edgevault-fulfillment-kit
OUT=$(mktemp -d)/edgevault

mkdir -p "$OUT/supabase/functions" "$OUT/client-pattern"

# The two guides, the manifest-free ones
cp "$KIT/README.md" "$KIT/SETUP.md" "$OUT/"

# The migration and the reference pages live here
cp -r "$KIT/supabase/migrations" "$OUT/supabase/"
cp -r "$KIT/client-pattern/."    "$OUT/client-pattern/"

# The six functions come from the storefront that runs them
for fn in stripe-webhook kit-download apparel-approval \
          create-apparel-order apparel-notify admin-orders; do
  cp -r "supabase/functions/$fn" "$OUT/supabase/functions/"
done

( cd "$(dirname "$OUT")" && zip -r edgevault-fulfillment-kit.zip edgevault )
```

## Before you sell a build

Two of the six have never been deployed anywhere:
`create-apparel-order` and the migration that secures the racewear table.
The storefront was reverted to writing through PostgREST because it was
calling a function that did not exist, which would have failed every order.
Shipping them is fine — they are reviewed code — but the listing must not
claim they are battle-tested in production, because they are not.

## Rename

Every table in the migration carries `{{PREFIX}}`. The functions do not: they
name `crf_orders`, `crf_order_files`, `crf_apparel_orders` and `crf_config`
directly. A buyer choosing a different prefix has to change the functions to
match, and SETUP.md step 3 should say so. Until it does, ship the kit with
`{{PREFIX}}` already replaced by `crf`, or the first `supabase db push`
succeeds and every function then queries a table that is not there.
