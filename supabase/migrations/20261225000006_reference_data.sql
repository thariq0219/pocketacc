-- Reference data required in every environment (not demo data; see seed.sql for that).

-- ---------------------------------------------------------------------------
-- Permissions (docs/SECURITY.md §3)
-- ---------------------------------------------------------------------------
insert into public.permissions (code, category, description) values
  ('business.settings',   'settings',  'Edit business profile and general settings'),
  ('user.manage',         'settings',  'Invite users, change roles, suspend users'),
  ('branch.manage',       'settings',  'Create and edit branches'),
  ('settings.tax',        'settings',  'Configure VAT rates and tax categories'),
  ('settings.numbering',  'settings',  'Configure document numbering'),
  ('settings.print',      'settings',  'Configure receipts and printers'),
  ('device.manage',       'settings',  'Register and revoke POS devices'),
  ('audit.read',          'settings',  'View the audit log'),
  ('product.read',        'catalog',   'View products and prices'),
  ('product.write',       'catalog',   'Create and edit products'),
  ('product.import',      'catalog',   'Bulk import products'),
  ('price.bulk_update',   'catalog',   'Bulk price updates'),
  ('sale.create',         'sales',     'Create sales at the POS'),
  ('sale.view_own',       'sales',     'View own sales'),
  ('sale.view_all',       'sales',     'View all sales'),
  ('sale.discount',       'sales',     'Apply discounts above the cashier limit'),
  ('sale.return',         'sales',     'Process returns'),
  ('sale.refund',         'sales',     'Process refunds'),
  ('sale.void',           'sales',     'Void a sale through a credit note'),
  ('proforma.write',      'sales',     'Create and edit proforma invoices'),
  ('customer.write',      'sales',     'Create and edit customers'),
  ('purchase.write',      'purchasing','Create purchase orders and invoices'),
  ('purchase.post',       'purchasing','Post purchases to inventory'),
  ('purchase.receive',    'purchasing','Receive goods'),
  ('supplier.write',      'purchasing','Create and edit suppliers'),
  ('inventory.adjust',    'inventory', 'Stock adjustments and counts'),
  ('inventory.transfer',  'inventory', 'Branch transfers'),
  ('report.sales',        'reports',   'Sales reports'),
  ('report.financial',    'reports',   'Profit and VAT reports'),
  ('report.inventory',    'reports',   'Inventory reports');

-- ---------------------------------------------------------------------------
-- System roles
-- ---------------------------------------------------------------------------
insert into public.roles (business_id, code, name_en, name_ar, is_system) values
  (null, 'owner',     'Owner',           'المالك',          true),
  (null, 'manager',   'Manager',         'المدير',          true),
  (null, 'cashier',   'Cashier',         'أمين الصندوق',    true),
  (null, 'inventory', 'Inventory Staff', 'موظف المخزون',    true);

-- Owner: everything
insert into public.role_permissions (role_id, permission_code)
select r.id, p.code from public.roles r cross join public.permissions p
where r.business_id is null and r.code = 'owner';

-- Manager
insert into public.role_permissions (role_id, permission_code)
select r.id, p.code from public.roles r
join public.permissions p on p.code in (
  'settings.print', 'device.manage',
  'product.read', 'product.write', 'product.import', 'price.bulk_update',
  'sale.create', 'sale.view_own', 'sale.view_all', 'sale.discount', 'sale.return', 'sale.refund', 'sale.void',
  'proforma.write', 'customer.write',
  'purchase.write', 'purchase.post', 'purchase.receive', 'supplier.write',
  'inventory.adjust', 'inventory.transfer',
  'report.sales', 'report.financial', 'report.inventory')
where r.business_id is null and r.code = 'manager';

-- Cashier
insert into public.role_permissions (role_id, permission_code)
select r.id, p.code from public.roles r
join public.permissions p on p.code in ('product.read', 'sale.create', 'sale.view_own', 'proforma.write', 'customer.write')
where r.business_id is null and r.code = 'cashier';

-- Inventory staff
insert into public.role_permissions (role_id, permission_code)
select r.id, p.code from public.roles r
join public.permissions p on p.code in (
  'product.read', 'product.write', 'product.import', 'purchase.receive', 'supplier.write',
  'inventory.adjust', 'inventory.transfer', 'report.inventory')
where r.business_id is null and r.code = 'inventory';

-- ---------------------------------------------------------------------------
-- Countries and tax defaults. ⚠ Verify Oman VAT with a tax advisor before production.
-- ---------------------------------------------------------------------------
insert into public.platform_countries (country_code, name_en, name_ar, currency, currency_decimals, timezone, is_enabled)
values ('OM', 'Oman', 'عُمان', 'OMR', 3, 'Asia/Muscat', true);

insert into public.platform_tax_defaults (country_code, code, kind, name_en, name_ar, rate, is_default, effective_from) values
  ('OM', 'STD',    'standard',   'Standard rate', 'النسبة الأساسية', 5.000, true,  '2021-04-16'),
  ('OM', 'ZERO',   'zero_rated', 'Zero-rated',    'نسبة صفرية',      0.000, false, '2021-04-16'),
  ('OM', 'EXEMPT', 'exempt',     'Exempt',        'معفى',            0.000, false, '2021-04-16');

-- ---------------------------------------------------------------------------
-- Subscription plan templates (prices are per-business; these are defaults only)
-- ---------------------------------------------------------------------------
insert into public.subscription_plans (code, name, default_price, default_duration_days, max_users, max_branches, max_devices) values
  ('trial',    'Trial',    0, 14,  3,  1, 2),
  ('standard', 'Standard', 0, 365, 10, 3, 6);

-- ---------------------------------------------------------------------------
-- Platform settings
-- ---------------------------------------------------------------------------
insert into public.platform_settings (key, value) values
  ('registration_mode', '"require_approval"'),  -- or "auto_trial"
  ('trial_days', '14');
