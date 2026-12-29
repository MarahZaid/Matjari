// `showcase` gives the first product a large tile; it needs enough products to fill two rows beside it.
export const gridLayout = (count, { wide, showcase }) => count < 3 ? 'sparse' : showcase && count >= 7 ? 'showcase' : wide || showcase ? 'by-four' : '';
