# Cambios

## 1.1.6

- Los inicios de sesión correctos ya no agotan el límite de intentos; se mantienen los límites para credenciales rechazadas.

## 1.1.5

- Ventas y renovaciones del administrador aceptan una clave de idempotencia, guardan la respuesta de Streaming Box cifrada y permiten reanudar el envío al cliente sin volver a cobrar.
- La operación de venta expone sus capacidades al CRM y la migración `069_admin_operation_idempotency` crea el registro de idempotencia.
- Requiere desplegar esta API antes de CRM `1.11.0`.
