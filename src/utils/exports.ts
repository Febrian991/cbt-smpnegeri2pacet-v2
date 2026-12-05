import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { ExamResult, Student } from '../types/cbt';

function safeExcelCell(val: unknown): string {
  const s = val === null || val === undefined ? '' : String(val);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

function escapeHtml(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function sortResultsByRank(results: ExamResult[]): ExamResult[] {
  return [...results].sort((a, b) => {
    if (b.final_score !== a.final_score) return b.final_score - a.final_score;
    if (a.cheat_count !== b.cheat_count) return a.cheat_count - b.cheat_count;
    return a.student_name.localeCompare(b.student_name);
  });
}

export function computeResultStats(results: ExamResult[]) {
  if (results.length === 0) {
    return {
      avg: 0,
      highest: 0,
      highestStudent: '-',
      lowest: 0,
      lowestStudent: '-',
      total: 0,
      passRate: 0,
    };
  }
  const sorted = sortResultsByRank(results);
  const sum = sorted.reduce((acc, r) => acc + r.final_score, 0);
  const passed = sorted.filter((r) => r.final_score >= 75).length;
  return {
    avg: Number((sum / sorted.length).toFixed(1)),
    highest: sorted[0].final_score,
    highestStudent: sorted[0].student_name,
    lowest: sorted[sorted.length - 1].final_score,
    lowestStudent: sorted[sorted.length - 1].student_name,
    total: sorted.length,
    passRate: Math.round((passed / sorted.length) * 100),
  };
}

export function exportResultsToExcel(
  results: ExamResult[],
  subjectLabel: string,
  examTitle: string
) {
  const sorted = sortResultsByRank(results);
  const stats = computeResultStats(sorted);

  const headerRows = [
    ['REKAPITULASI RESMI HASIL UJIAN SEKOLAH (CBT)'],
    ['Judul Ujian', examTitle],
    ['Mata Pelajaran', subjectLabel],
    ['Tanggal Ekspor', new Date().toLocaleString('id-ID')],
    [],
    ['RINGKASAN STATISTIK', 'Rata-Rata', stats.avg, 'Tertinggi', stats.highest, 'Terendah', stats.lowest, 'Ketuntasan (>=75)', `${stats.passRate}%`],
    [],
    ['Rank', 'NISN', 'Nama Siswa', 'Kelas', 'Mata Pelajaran', 'Nilai Akhir', 'Benar', 'Salah', 'Kosong', 'Pelanggaran Tab', 'Status', 'Waktu Selesai'],
  ];

  const dataRows = sorted.map((r, idx) => [
    idx + 1,
    r.student_nisn,
    r.student_name,
    r.student_class,
    r.subject,
    r.final_score,
    r.correct_count,
    r.incorrect_count,
    r.unattempted_count,
    r.cheat_count,
    r.final_score >= 75 ? 'Tuntas' : 'Perlu Remedial',
    r.completed_at,
  ]);

  const allRows = [...headerRows, ...dataRows];
  const tableHtml = allRows
    .map(
      (row) =>
        `<tr>${row
          .map((cell) => `<td>${escapeHtml(safeExcelCell(cell))}</td>`)
          .join('')}</tr>`
    )
    .join('\n');

  const htmlDoc = `<!DOCTYPE html>
<html xmlns:x="urn:schemas-microsoft-com:office:excel">
<head><meta charset="utf-8" /></head>
<body><table border="1">${tableHtml}</table></body>
</html>`;

  const safeSubject = subjectLabel.replace(/[^a-zA-Z0-9_-]/g, '_');
  const blob = new Blob([htmlDoc], { type: 'application/vnd.ms-excel;charset=utf-8' });
  triggerBlobDownload(blob, `Rekap_Nilai_CBT_${safeSubject}.xls`);
}

export function exportResultsToPDF(
  results: ExamResult[],
  subjectLabel: string,
  examTitle: string,
  teacherName: string
) {
  const sorted = sortResultsByRank(results);
  const stats = computeResultStats(sorted);
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text('LEMBAR REKAPITULASI RESMI HASIL UJIAN SEKOLAH', 105, 16, { align: 'center' });

  doc.setFontSize(10);
  doc.setFont('helvetica', 'normal');
  doc.text(examTitle, 105, 22, { align: 'center' });
  doc.text(`Mata Pelajaran: ${subjectLabel}   |   Tanggal Cetak: ${new Date().toLocaleDateString('id-ID')}`, 105, 27, { align: 'center' });

  doc.setDrawColor(30, 41, 59);
  doc.setLineWidth(0.5);
  doc.line(14, 31, 196, 31);

  autoTable(doc, {
    startY: 35,
    head: [['Rata-Rata', 'Tertinggi', 'Terendah', 'Total Peserta', 'Ketuntasan (>=75)']],
    body: [[
      String(stats.avg),
      `${stats.highest} (${stats.highestStudent})`,
      `${stats.lowest} (${stats.lowestStudent})`,
      `${stats.total} Siswa`,
      `${stats.passRate}%`,
    ]],
    theme: 'grid',
    headStyles: { fillColor: [30, 64, 175], fontSize: 8, halign: 'center' },
    bodyStyles: { fontSize: 8, halign: 'center', fontStyle: 'bold' },
  });

  const finalYAfterSummary = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 55;

  autoTable(doc, {
    startY: finalYAfterSummary + 6,
    head: [['Rank', 'NISN', 'Nama Siswa', 'Kelas', 'Nilai', 'B / S / K', 'Pelanggaran', 'Waktu Selesai']],
    body: sorted.map((r, idx) => [
      idx + 1,
      r.student_nisn,
      r.student_name,
      r.student_class,
      r.final_score,
      `${r.correct_count} / ${r.incorrect_count} / ${r.unattempted_count}`,
      `${r.cheat_count}x`,
      r.completed_at,
    ]),
    theme: 'striped',
    headStyles: { fillColor: [15, 23, 42], fontSize: 8 },
    bodyStyles: { fontSize: 8 },
    columnStyles: {
      0: { halign: 'center', cellWidth: 11 },
      1: { cellWidth: 25 },
      3: { halign: 'center', cellWidth: 16 },
      4: { halign: 'center', fontStyle: 'bold', cellWidth: 14 },
      5: { halign: 'center', cellWidth: 22 },
      6: { halign: 'center', cellWidth: 20 },
    },
  });

  const tableEndY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 180;
  const sigY = tableEndY + 14 > 255 ? 25 : tableEndY + 14;
  if (tableEndY + 14 > 255) {
    doc.addPage();
  }

  doc.setFontSize(9);
  doc.setFont('helvetica', 'normal');
  doc.text('Mengetahui,', 38, sigY, { align: 'center' });
  doc.text('Kepala Sekolah', 38, sigY + 5, { align: 'center' });
  doc.text('( ........................................ )', 38, sigY + 25, { align: 'center' });

  doc.text('Dibuat Oleh,', 162, sigY, { align: 'center' });
  doc.text(teacherName || 'Guru Mata Pelajaran', 162, sigY + 5, { align: 'center' });
  doc.text('( ........................................ )', 162, sigY + 25, { align: 'center' });

  const safeSubject = subjectLabel.replace(/[^a-zA-Z0-9_-]/g, '_');
  doc.save(`Laporan_Resmi_CBT_${safeSubject}.pdf`);
}

export function downloadStudentExcelTemplate() {
  const rows = [
    ['NISN', 'Nama Lengkap', 'Kelas', 'Password'],
    ['0081234501', 'Aditya Pratama Putra', 'IX-A', '123'],
    ['0081234502', 'Aisyah Putri Maharani', 'IX-A', '123'],
    ['0081234503', 'Bagas Kurniawan', 'IX-B', '123'],
  ];
  const csv = rows
    .map((row) =>
      row
        .map((cell) => `"${safeExcelCell(cell).replace(/"/g, '""')}"`)
        .join(',')
    )
    .join('\r\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
  triggerBlobDownload(blob, 'Template_Data_Siswa_CBT.csv');
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export async function parseStudentsExcelFile(file: File): Promise<Student[]> {
  const nameLower = file.name.toLowerCase();
  if (nameLower.endsWith('.xlsx')) {
    throw new Error('Gunakan format CSV (Template_Data_Siswa_CBT.csv) untuk impor peserta.');
  }

  const text = await file.text();
  let rows: Record<string, string>[] = [];

  if (/<table[\s>]/i.test(text)) {
    const doc = new DOMParser().parseFromString(text, 'text/html');
    const trList = Array.from(doc.querySelectorAll('tr'));
    if (trList.length > 1) {
      const headers = Array.from(trList[0].querySelectorAll('th,td')).map((el) =>
        (el.textContent || '').trim()
      );
      rows = trList.slice(1).map((tr) => {
        const cells = Array.from(tr.querySelectorAll('td,th')).map((el) =>
          (el.textContent || '').trim()
        );
        const obj: Record<string, string> = {};
        headers.forEach((h, idx) => {
          obj[h] = cells[idx] || '';
        });
        return obj;
      });
    }
  } else {
    const cleanText = text.replace(/^\uFEFF/, '');
    const lines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length > 1) {
      const firstLine = lines[0];
      const delimiter = firstLine.includes(';') && !firstLine.includes(',') ? ';' : firstLine.includes('\t') ? '\t' : ',';
      const headers = parseCsvLine(firstLine, delimiter);
      rows = lines.slice(1).map((line) => {
        const cols = parseCsvLine(line, delimiter);
        const obj: Record<string, string> = {};
        headers.forEach((h, idx) => {
          obj[h] = cols[idx] || '';
        });
        return obj;
      });
    }
  }

  const imported: Student[] = [];
  rows.forEach((row: Record<string, string>, index: number) => {
    const nisn = String(row['NISN'] ?? row['nisn'] ?? row['No Peserta'] ?? '').trim();
    const name = String(row['Nama Lengkap'] ?? row['Nama'] ?? row['name'] ?? '').trim();
    const className = String(row['Kelas'] ?? row['Rombel'] ?? row['class'] ?? 'IX-A').trim();
    const password = String(row['Password'] ?? row['password'] ?? '123').trim() || '123';

    if (nisn && name) {
      imported.push({
        id: `s-imp-${Date.now()}-${index}`,
        nisn,
        name,
        className: className || 'IX-A',
        password,
      });
    }
  });
  return imported;
}

export async function compressImageToDataUrl(file: File, maxBytes = 80 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca berkas gambar.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Format gambar tidak valid.'));
      img.onload = () => {
        const maxWidth = 960;
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        let quality = 0.85;
        let dataUrl = canvas.toDataURL('image/jpeg', quality);
        while (dataUrl.length * 0.75 > maxBytes && quality > 0.25) {
          quality -= 0.1;
          dataUrl = canvas.toDataURL('image/jpeg', quality);
        }
        resolve(dataUrl);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}
