# FitFuel — candidate build (31 Dec 2026)

This is a **review candidate**, not a production deployment.

- `index.html` combines the Cloudflare layout UI with secure order creation, parser queue controls, product search/pagination, digital products, customer digital delivery, and expanded order/payment controls. Checkout and customer-account payment actions update immediately when the buyer selects a method; manual Kaspi QR routes to WhatsApp, while provider buttons remain disabled until secure integrations are configured.
- `supabase/functions/` contains Edge Function source. `create-order` is active as version 9 and validates selected size-level stock, permits separate cart lines for different sizes of the same product, and passes the selected size to the secure RPC. The SQL order trigger is the final atomic stock check. `digital-delivery` and `digital-file-upload` are active; `cdek-api` source in this candidate includes strict exact-city matching and is not yet deployed.
- Product inventory is active in the connected Supabase project: `products.available` controls sale permission, `products.stock_quantity` stores aggregate physical stock, and order triggers reserve stock on creation and restore it once when an order is cancelled. The applied SQL is documented in `supabase/sql/applied/product_inventory_stock_2026-12-31.sql`.
- `supabase/sql/secure_order_creation_lockdown.sql` is a release-gated script. Do not apply until the secure frontend is published and end-to-end checkout tests pass.
- `robots.txt` and `sitemap.xml` target the current Netlify domain.
- `backups/` contains the original HTML variants supplied today.

No Netlify deployment or production Supabase schema/function change was performed while preparing this candidate. The payment button updates and SQL alignment in this package are test-only changes and still require staging verification.


## Размеры одежды и обуви (подготовлено локально)

- Добавлены категории «Одежда» и «Обувь» в форму создания товара.
- Размерные остатки задаются отдельно: `XS:2, S:4, M:3, ... 8XL:1` или `36:2, 37:1, ... 46:0`.
- Галерея товара предлагает выбрать размер; выбранный размер сохраняется в корзине и заказе.
- Карточки каталога используют фиксированную высоту заголовка/описания и единый ритм элементов.
- Серверная миграция применена к подключённому Supabase 1 января 2027 года. SQL находится в `supabase/sql/applied/fitfuel_size_variant_inventory_2027-01-01.sql`; Edge Function `create-order` развёрнута как версия 9. Проверены списание и возврат по конкретным размерам в транзакции с откатом тестовых данных.

## Админка — визуальная доработка (1 Jan 2027)

- Увеличены вертикальные интервалы между строками товаров и карточками админки.
- Уменьшены служебные шрифты и кнопки в таблице товаров.
- Поля ввода и селекторы ограничены по ширине, включены переносы длинного текста, чтобы подписи и элементы управления не перекрывались.
- Для товаров с размерами общий остаток рассчитывается из суммарного количества вариантов; поле общего остатка заблокировано для ручного редактирования, изменения делаются через «Размеры / остатки».
- На мобильных карточках выровнены заголовки, описания, статус наличия, цена и кнопка корзины; высота фото и строки карточек фиксирована, лишняя полоска миниатюр скрыта (галерея открывается нажатием на фото).
- Мобильный каталог и админка находятся в локальной сборке и не опубликованы в Netlify.


## Оформление заказа — переход после успешного сохранения (1 Jan 2027)

- После подтверждённого сервером создания заказа для вошедшего покупателя личный кабинет открывается сразу на вкладке «Мои заказы»; список заново загружается из Supabase, где новый заказ должен идти первым по `created_at`.
- Для гостя показывается отдельное окно подтверждения с номером заказа, составом и итогом. Гостю не обещается автоматическое появление заказа в аккаунте, поскольку заказ создаётся без `user_id`.
- Корзина и форма очищаются только после получения полного подтверждённого заказа от `create-order`. При ошибке сохранения корзина и заполненные поля остаются.
- Изменения сделаны только в локальной копии; публикация и изменения Supabase не выполнялись.

## Загрузка фотографий товаров — тестовая доработка (1 Jan 2027)

- Загрузка JPG/PNG/WEBP проверяет тип и размер каждого файла (не более 8 МБ).
- Если загрузка нескольких фото прерывается на середине, уже загруженные объекты удаляются из `product-images`; исходная ошибка загрузки сохраняется.
- Если запись списка фотографий в строку товара не проходит, тестовая логика пытается удалить загруженные объекты и откатить только что созданную строку товара.
- При сохранении галереи удалённые из списка файлы удаляются из Storage только после успешного сохранения нового списка в `products`. Если Storage DELETE не сработал, показывается предупреждение.
- Проверка ограничения на стороне Storage пока не применена. Перед публикацией отдельно установить для bucket `product-images` лимит 8 MB и разрешённые MIME-типы `image/jpeg`, `image/png`, `image/webp` через настройки bucket в Supabase Dashboard. Не менять лимит глобально для всего проекта.
- Это локальная тестовая сборка. Ни Netlify, ни Supabase Storage bucket, политики или существующие товары не изменялись.

## Consolidated follow-up work (1 Jan 2027)

- Full scope and release gates: `docs/FITFUEL_MASTER_IMPLEMENTATION_PLAN_2027-01-01.md`.
- Bucket-specific Storage limit SQL (8 MiB; JPEG/PNG/WEBP): `supabase/sql/pending/product_images_bucket_limits_pending.sql`.
- Separate reversible 90-day terminal-order archive SQL: `supabase/sql/pending/order_archive_90_days_pending.sql`.
- Both SQL files are pending review only. They have NOT been applied to Supabase. No archive scheduler has been enabled. Netlify has NOT been published.


## Admin order archive UI (candidate)
- Added a separate **Архив** tab in the admin panel with search by order number, customer name, or phone and a status filter.
- Terminal cloud orders (`Доставлен`, `Выполнен`, `Отменён`) expose an explicit **В архив** action.
- Archived orders can be restored to the active orders list. The existing soft-trash (`deleted_at`) remains separate.
- The UI calls `fitfuel_archive_orders` and `fitfuel_restore_archived_orders`; the migration `supabase/sql/pending/order_archive_90_days_pending.sql` must be applied and tested in a staging database first.
- Active order list excludes archived and soft-trashed rows. Automatic 90-day scheduling is intentionally not enabled.
- This is a local candidate only; no production database or deployment changes were made.

## FitFuel v6.9 — компактные окна и личный кабинет (2027-01-01)

- Checkout modal: компактная двухколоночная раскладка, отдельные правила для узких и низких экранов, сообщения CDEK и блок оплаты учитываются в сетке.
- Убрано принудительное обрезание области Cloudflare Turnstile; блок проверки больше не получает искусственную максимальную высоту.
- Личный кабинет: заголовок остаётся на месте, профиль/вкладки/разделы размещены в отдельной внутренней области; прокрутка длинного списка заказов не двигает всю оболочку окна.
- Поля профиля и карточки заказов уплотнены без удаления функций.
- Вход, регистрация и восстановление пароля остаются компактными; при необходимости сообщение об ошибке не обрезается.
- Статические проверки HTML/JS/CSS и ZIP выполнены. Автоматический браузерный screenshot test не завершился в доступной среде; проверка на реальном Android-телефоне всё ещё нужна.
- Все изменения только в архиве-кандидате. Не публиковать до визуальной проверки и проверки зависимостей.
