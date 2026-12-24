# Acciones y Letras del Tesoro (España) para Wealthfolio

> **In English:** a [Wealthfolio](https://wealthfolio.app) add-on that takes share dividends, purchases,
> sales and custody fees, and Spanish Treasury bills (_Letras del Tesoro_), from the bank's transactions
> to their own securities accounts. It is only useful with the texts of BBVA, ABANCA and Uptevia and
> Spanish taxes, so the interface is only in Spanish.

Add-on de [Wealthfolio](https://wealthfolio.app) que lleva a tus carteras los dividendos, las compras, las
ventas y los gastos de custodia de acciones, y las Letras del Tesoro de España, a partir de los
movimientos del banco.

Hecho para Wealthfolio 3.14.0 o superior y para cuentas en euros. No usa la red.

> **Alcance.** Está hecho para acciones con BBVA, ABANCA o Uptevia, y para Letras compradas con cuenta
> directa en el Banco de España y cobradas en BBVA. No está previsto adaptarlo a otros bancos, países ni
> productos. Los avisos de errores son útiles; si necesitas una adaptación, puedes hacer tu propia copia
> (fork): la licencia MIT lo permite.

Es un proyecto personal, sin relación con Wealthfolio, los bancos que nombra, el Banco de España ni el
Tesoro Público. Las cifras que propone son orientativas: compruébalas con el justificante antes de
registrarlas o de usarlas en la Renta.

## Instalación

1. Guarda una copia de seguridad de Wealthfolio.
2. Descarga `wealthfolio-acciones-letras-addon-0.4.0.zip` de la página _Releases_.
3. En Wealthfolio, ve a **Ajustes → Complementos**, pulsa **Instalar desde archivo** y elige el zip.
4. Ábrelo y elige tus cuentas en «Carteras y cuentas».

### Si vienes de «Letras del Tesoro»

Sustituye al add-on [Letras del Tesoro](https://github.com/Xavava/wealthfolio-letras-tesoro-espana), que ya no se actualiza.
Instala este, ábrelo, comprueba que en «Carteras y cuentas» sale tu cuenta de las Letras y quita el
antiguo. Lo ya registrado se reconoce y no se repite.

No trae el contador de Letras ni «Corregir» las comisiones. Si registraste algo con una versión anterior
a la 0.3.0 y el antiguo te ofrece corregirlo, hazlo antes de quitarlo.

## Qué hace

Al pulsar **Buscar** lee los movimientos del banco y enseña los de acciones y Letras que todavía no
están vinculados con una cartera. Nada se guarda hasta que pulsas **Registrar**, que vale para todos los
marcados.

| Movimiento del banco | Lo que crea en la cartera          | Lo que escribes tú                         |
| -------------------- | ---------------------------------- | ------------------------------------------ |
| Dividendo            | Dividendo y transferencia saliente | Nada, salvo corregir                       |
| Compra               | Transferencia entrante y compra    | Las acciones, si el banco no las dice      |
| Venta                | Venta y transferencia saliente     | Acciones y precio, si el banco no los dice |
| Gastos de custodia   | Transferencia entrante y comisión  | Nada                                       |
| Compra de Letras     | Transferencia entrante y compra    | Nada                                       |
| Intereses de Letras  | Interés y transferencia saliente   | Nada                                       |
| Devolución de Letras | Venta, interés y transferencia     | Nada, salvo corregir cuántas son           |

El movimiento del banco pasa a ser una transferencia vinculada con la de la cartera.

## Qué movimientos reconoce

- **BBVA:** los que empiezan por «VALORES - …», también la custodia («ADMINISTRACION DE DEPOSITOS»).
- **ABANCA:** «DIVIDENDOS 100 EMPRESA (ISIN)», «COMPRA 100 EMPRESA A 1,23 EUR (ISIN)» y, por analogía,
  «VENTA …». Su custodia no se reconoce.
- **Uptevia y otros registradores:** cualquier ingreso cuyo ordenante se llame igual que una de tus
  carteras. Puede ser un dividendo o una venta: lo eliges tú, y no sale marcado.
- **Letras del Tesoro:** los pagos al Banco de España y los suyos («BANCO DE ESPAÑA …»), como los escribe
  BBVA, en cualquier cuenta.

Los textos de cada banco están en `src/lib/banks.ts`, y los de las Letras, en `src/letras/movements.ts`.

## Carteras y cuentas

La primera vez, elige en **Carteras y cuentas** en qué cuenta cobra y paga cada cartera. El add-on solo
mira esas cuentas, y lleva sus movimientos a su cartera. Se puede cambiar cuando quieras; antes,
registra lo que quede pendiente en la cuenta anterior. Las que no sean de acciones, déjalas sin cuenta;
**Ocultar** las quita de la lista.

Varias carteras pueden compartir una cuenta. Entonces decide el texto del banco: un pago de Uptevia va a
la cartera «Uptevia», y un movimiento de valores de BBVA, a la que lleva «BBVA» en el nombre.

Sirve cualquier cartera de tipo Valores, en EUR y con modo de seguimiento Transacciones, aunque esté
desactivada. La empresa tiene que constar ya en alguna: la primera compra de una empresa nueva se
registra a mano.

La lista es un desplegable: sale abierta solo si falta elegir alguna cuenta.

## Letras del Tesoro

En **Carteras y cuentas** se elige dónde se guardan. La primera vez se propone sola la cuenta que ya las
tiene, también si las registró el add-on separado «Letras del Tesoro», y se recuerda aunque le cambies el
nombre. Esa cuenta deja de salir como cartera de acciones. Si ya hay Letras registradas en otra, avisa y no
deja registrar para no repetirlas.

Todas van al activo `LETRAS`: 1 título es 1 Letra, a su valor nominal de 1.000 €. Si un ingreso está cerca
de un múltiplo de 1.000 € se toma como devolución, y si no, todo son intereses; se puede corregir. La
comisión del Banco de España es el 0,15 % de lo que envía al renovar o vencer, entre 0,90 € y 200 €. Lo que
sobra de una compra nueva llega sin comisión. No hay retención.

Las reglas están en `src/letras/`.

## Cuidado al borrar

Wealthfolio borra las dos partes de una transferencia vinculada: si borras la de la cartera, **también se
borra el movimiento del banco**. Para deshacer un registro, primero «Desvincular transferencia».

## De dónde salen las cifras de las acciones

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

- **Cuentas** (`getAll`): encontrar las carteras, la cuenta de las Letras y las cuentas del banco.
- **Movimientos** (`search`, `create`, `update`, `linkTransfer`): buscar los del banco, crear la
  operación y vincular la transferencia.

El vínculo de cada cartera con su cuenta, y la cuenta de las Letras, se guardan en el propio add-on. No se conecta a internet. Necesita Wealthfolio 3.14.0 o posterior.

## Desarrollo

```bash
pnpm install
pnpm test
pnpm bundle   # crea el zip en dist/
```

## Licencia

[MIT](LICENSE)
