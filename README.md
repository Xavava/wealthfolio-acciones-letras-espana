# Acciones para Wealthfolio

Lleva a tus carteras de [Wealthfolio](https://wealthfolio.app) los dividendos, las compras, las ventas
y los gastos de custodia de acciones que pasan por el banco, a partir de sus movimientos.

## Qué hace

Al pulsar **Buscar** lee los movimientos de tus cuentas y enseña los de acciones que todavía no están
vinculados con una cartera. Nada se guarda hasta que pulsas **Registrar**.

| Movimiento del banco | Lo que crea en la cartera          | Lo que escribes tú                         |
| -------------------- | ---------------------------------- | ------------------------------------------ |
| Dividendo            | Dividendo y transferencia saliente | Nada, salvo corregir                       |
| Compra               | Transferencia entrante y compra    | Las acciones, si el banco no las dice      |
| Venta                | Venta y transferencia saliente     | Acciones y precio, si el banco no los dice |
| Gastos de custodia   | Transferencia entrante y comisión  | Nada                                       |

El movimiento del banco pasa a ser una transferencia vinculada con la de la cartera.

## Qué movimientos reconoce

- **BBVA:** los que empiezan por «VALORES - …», también la custodia («ADMINISTRACION DE DEPOSITOS»).
- **ABANCA:** «DIVIDENDOS 100 EMPRESA (ISIN)», «COMPRA 100 EMPRESA A 1,23 EUR (ISIN)» y, por analogía,
  «VENTA …». Su custodia no se reconoce.
- **Uptevia y otros registradores:** cualquier ingreso cuyo ordenante se llame igual que una de tus
  carteras. Puede ser un dividendo o una venta: lo eliges tú, y no sale marcado.

Los textos de cada banco están en `src/lib/banks.ts`.

## A qué cartera va

Propone la que tenía esas acciones en esa fecha. Si son varias, o es una compra, la que lleva el nombre
del banco. Se puede cambiar en cada movimiento, y si no está claro te pide elegirla.

Sirve cualquier cuenta de tipo Valores, en EUR y con modo de seguimiento Transacciones, aunque esté
desactivada. La empresa tiene que constar ya en alguna cartera: la primera compra de una empresa nueva
se registra a mano.

## De dónde salen las cifras

Muchas veces el banco solo dice el importe final. El resto se deduce con estas tarifas, y se puede
corregir antes de registrar:

| Dividendos | Retención | Comisión                                                      |
| ---------- | --------- | ------------------------------------------------------------- |
| BBVA       | 19 %      | 0,25 % tras la retención, mínimo 2 €, más IVA; gratis en BBVA |
| ABANCA     | 19 %      | 0,30 € más IVA (estimada)                                     |
| Uptevia    | 12,8 %    | Ninguna                                                       |

- **Compras en BBVA:** 0,60 %, mínimo 9 €; 3 € en acciones de BBVA. **Ventas:** 0,60 %, mínimo 9 €.
- **Impuesto en las compras:** 0,2 % desde el 16/01/2021, el de las grandes empresas españolas. En
  otras acciones hay que corregirlo.

La comisión nunca se escribe: es siempre lo que falta para llegar al importe del banco, así que las
cuentas cuadran aunque la tarifa cambie. Si no es la habitual, avisa. El IVA se guarda con los
impuestos. Las tarifas están en `src/lib/tariff.ts`.

## Gastos de custodia

Salen aparte y sin marcar. Al registrarlos cuentan en la rentabilidad de la cartera; a cambio, en
Gastos dejan de aparecer como gasto y pasan a contar como ahorro, como cualquier transferencia a una
cuenta de valores.

## Permisos

- **Cuentas** (`getAll`): encontrar las carteras y las cuentas del banco.
- **Movimientos** (`search`, `create`, `update`, `linkTransfer`): buscar los del banco, crear la
  operación y vincular la transferencia.

No se conecta a internet. Necesita Wealthfolio 3.14.0 o posterior.

## Desarrollo

```bash
pnpm install
pnpm test
pnpm bundle   # crea el zip en dist/
```

## Licencia

MIT
