# Acciones BBVA para Wealthfolio

Lleva a tu cartera de [Wealthfolio](https://wealthfolio.app) los dividendos, las compras y las ventas
de acciones que pasan por tu cuenta de BBVA, a partir de los movimientos del banco.

## Qué hace

Al pulsar **Buscar** lee los movimientos del banco cuyo texto empieza por «VALORES - …» y enseña los
que todavía no están vinculados con la cartera. Nada se guarda hasta que pulsas **Registrar**.

| Movimiento del banco | Lo que crea en la cartera          | Lo que escribes tú       |
| -------------------- | ---------------------------------- | ------------------------ |
| Dividendo            | Dividendo y transferencia saliente | Nada, salvo corregir     |
| Compra de títulos    | Transferencia entrante y compra    | Las acciones             |
| Venta de títulos     | Venta y transferencia saliente     | Las acciones y el precio |

El movimiento del banco pasa a ser una transferencia vinculada con la de la cartera. Los gastos de
custodia («ADMINISTRACION DE DEPOSITOS») no se tocan.

## De dónde salen las cifras

El banco solo dice el importe final. El resto se deduce con la tarifa que muestran los justificantes de
BBVA de 2024 a 2026, y se puede corregir antes de registrar:

- **Dividendos:** retención del 19 %; comisión del 0,25 % de lo que queda, mínimo 2 €, más IVA. Las
  acciones de BBVA no la pagan.
- **Compras:** impuesto del 0,2 %; comisión del 0,60 %, mínimo 9 €. En acciones de BBVA, 3 €.
- **Ventas:** la misma comisión, mínimo 9 €, y sin impuesto. Solo se usa para avisar.

La comisión nunca se escribe: es siempre lo que falta para llegar al importe del banco, así que las
cuentas cuadran aunque la tarifa cambie. Si no es la habitual, avisa. El IVA se guarda con los
impuestos, y el desglose completo queda en la operación.

La tarifa está en `src/lib/tariff.ts`.

## Qué necesita

- Wealthfolio 3.14.0 o posterior.
- Una sola cuenta de tipo Valores, en EUR, con modo de seguimiento Transacciones y «BBVA» en el nombre.
- Que la empresa ya esté en la cartera. La primera compra de una empresa nueva se registra a mano.

## Permisos

- **Cuentas** (`getAll`): encontrar la cartera.
- **Movimientos** (`search`, `create`, `update`, `linkTransfer`): buscar los del banco, crear la
  operación y vincular la transferencia.

No se conecta a internet.

## Desarrollo

```bash
pnpm install
pnpm test
pnpm bundle   # crea el zip en dist/
```

## Licencia

MIT
