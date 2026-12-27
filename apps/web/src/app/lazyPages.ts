import { lazy } from 'react'

// Business pages load on demand to keep the first download small (POS devices on mobile data).
export const ProductsPage = lazy(() => import('../pages/products').then((m) => ({ default: m.ProductsPage })))
export const ProductEditorPage = lazy(() => import('../pages/products').then((m) => ({ default: m.ProductEditorPage })))
export const CatalogMastersPage = lazy(() => import('../pages/products').then((m) => ({ default: m.CatalogMastersPage })))
export const ImportPage = lazy(() => import('../pages/catalogTools').then((m) => ({ default: m.ImportPage })))
export const LabelsPage = lazy(() => import('../pages/catalogTools').then((m) => ({ default: m.LabelsPage })))
export const MenuOptionsPage = lazy(() => import('../pages/restaurant').then((m) => ({ default: m.MenuOptionsPage })))
export const StockPage = lazy(() => import('../pages/stock').then((m) => ({ default: m.StockPage })))
export const AdjustmentPage = lazy(() => import('../pages/stock').then((m) => ({ default: m.AdjustmentPage })))
export const MovementsPage = lazy(() => import('../pages/stock').then((m) => ({ default: m.MovementsPage })))
export const SuppliersPage = lazy(() => import('../pages/purchasing').then((m) => ({ default: m.SuppliersPage })))
export const SupplierStatementPage = lazy(() =>
  import('../pages/supplierStatement').then((m) => ({ default: m.SupplierStatementPage })),
)
export const PurchasesPage = lazy(() => import('../pages/purchasing').then((m) => ({ default: m.PurchasesPage })))
export const PurchaseEditorPage = lazy(() => import('../pages/purchasing').then((m) => ({ default: m.PurchaseEditorPage })))
export const PurchaseOrdersPage = lazy(() => import('../pages/purchasing').then((m) => ({ default: m.PurchaseOrdersPage })))
export const PurchaseOrderEditorPage = lazy(() =>
  import('../pages/purchasing').then((m) => ({ default: m.PurchaseOrderEditorPage })),
)
export const PosPage = lazy(() => import('../pages/pos').then((m) => ({ default: m.PosPage })))
export const CashDrawerPage = lazy(() => import('../pages/pos').then((m) => ({ default: m.CashDrawerPage })))
export const OverviewPage = lazy(() => import('../pages/overview').then((m) => ({ default: m.OverviewPage })))
export const PublicInvoicePage = lazy(() => import('../pages/publicInvoice').then((m) => ({ default: m.PublicInvoicePage })))
export const SalesInvoicePage = lazy(() => import('../pages/invoice').then((m) => ({ default: m.SalesInvoicePage })))
export const TeamPage = lazy(() => import('../pages/team').then((m) => ({ default: m.TeamPage })))
export const SalesPage = lazy(() => import('../pages/sales').then((m) => ({ default: m.SalesPage })))
export const SaleDetailPage = lazy(() => import('../pages/sales').then((m) => ({ default: m.SaleDetailPage })))
export const ProformasPage = lazy(() => import('../pages/sales').then((m) => ({ default: m.ProformasPage })))
export const ProformaEditorPage = lazy(() => import('../pages/sales').then((m) => ({ default: m.ProformaEditorPage })))
export const CustomersPage = lazy(() => import('../pages/sales').then((m) => ({ default: m.CustomersPage })))
export const CustomerAccountPage = lazy(() =>
  import('../pages/customerAccount').then((m) => ({ default: m.CustomerAccountPage })),
)
export const SettingsPage = lazy(() => import('../pages/settings').then((m) => ({ default: m.SettingsPage })))
export const SyncCenterPage = lazy(() => import('../pages/syncCenter').then((m) => ({ default: m.SyncCenterPage })))
export const ReportsPage = lazy(() => import('../pages/reports').then((m) => ({ default: m.ReportsPage })))
export const DailySalesPage = lazy(() => import('../pages/accounts').then((m) => ({ default: m.DailySalesPage })))
export const BillsPage = lazy(() => import('../pages/accounts').then((m) => ({ default: m.BillsPage })))

// Only the PocketAcc admin opens this.
export const AdminBusinessesPage = lazy(() => import('../pages/admin').then((m) => ({ default: m.AdminBusinessesPage })))
