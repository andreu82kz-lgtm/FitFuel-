-- Phase 2: run ONLY after the new Netlify frontend has been published
-- and successful guest + signed-in checkout tests have passed.
-- This closes direct browser INSERT access; existing orders are untouched.

DROP POLICY IF EXISTS "Customers can create own orders" ON public.orders;
DROP POLICY IF EXISTS "Guests can create orders" ON public.orders;

REVOKE INSERT ON TABLE public.orders FROM anon;
REVOKE INSERT ON TABLE public.orders FROM authenticated;

-- Do not drop SELECT / UPDATE / DELETE policies.
-- The create-order Edge Function uses service_role and the restricted RPC.
