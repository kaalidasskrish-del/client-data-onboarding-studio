import * as XLSX from 'xlsx';
const rows = [
  ['Customer Name', 'E-mail Address', 'Mobile No', 'Company / Org', 'Joined On', 'Notes'],
  ['Asha Rao', 'asha@acme.in', '+91 98765 43210', 'Acme', '2026-01-12', 'vip'],
  ['Ben Thomas', 'ben@globex.com', '+91 98111 22233', 'Globex', '12/02/2026', ''],
  ['', 'noname@acme.in', '+91 90000 11111', 'Acme', '2026-03-01', 'missing name'],
  ['Chitra', 'chitra-at-mail', '12345', 'Initech', '2026-03-09', 'bad email and phone'],
  ['Dev Patel', 'dev@umbrella.co', '+91 99887 76655', 'Umbrella', '2026-04-18', ''],
  ['Asha Rao', 'asha@acme.in', '+91 98765 43210', 'Acme', '2026-01-12', 'duplicate'],
  ['Farah Khan', 'farah@stark.in', '+91 97654 32109', 'Stark', 'not-a-date', 'bad date'],
  ['Gopal', 'gopal@wayne.in', '+91 96543 21098', 'Wayne', '2026-05-02', ''],
];
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Customers');
XLSX.writeFile(wb, new URL('../samples/messy-customers.xlsx', import.meta.url).pathname);
console.log('samples/messy-customers.xlsx written');
