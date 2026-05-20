require('dotenv').config();
const express = require('express');
const { open } = require('sqlite');
const sqlite3 = require('sqlite3');
const { Ollama } = require('ollama');

const app = express();
app.use(express.json());
app.use(express.static('public')); // Serve the frontend files

// Initialize Ollama (Make sure Ollama app is running on your PC)
const ollama = new Ollama({ host: 'http://127.0.0.1:11434' });
let db;

// =====================================================================
// 1. DATABASE SETUP
// =====================================================================
async function setupDatabase() {
    db = await open({ filename: './hr_data.db', driver: sqlite3.Database });

    await db.exec(`CREATE TABLE IF NOT EXISTS employees (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, vacation INTEGER, sick INTEGER, face_descriptor TEXT, shift TEXT)`);
    await db.exec(`CREATE TABLE IF NOT EXISTS leave_applications (id INTEGER PRIMARY KEY AUTOINCREMENT, emp_name TEXT, position TEXT, leave_type TEXT, days REAL, dates TEXT, status TEXT)`);
    await db.exec(`CREATE TABLE IF NOT EXISTS attendance (id INTEGER PRIMARY KEY AUTOINCREMENT, emp_name TEXT, date TEXT, time_in TEXT, time_out TEXT, remarks TEXT)`);

    // 🔥 SMART UPGRADE: Add Overtime 6-Punch tracking safely!
    try { await db.exec(`ALTER TABLE attendance ADD COLUMN overtime REAL DEFAULT 0`); } catch (e) {}
    try { await db.exec(`ALTER TABLE attendance ADD COLUMN ot_in TEXT`); } catch (e) {}
    try { await db.exec(`ALTER TABLE attendance ADD COLUMN ot_out TEXT`); } catch (e) {}
    
    console.log("Database seamlessly upgraded to 6-Punch DTR!");

    // 🔥 SMART UPGRADE: Add Overtime tracking safely!
    try { await db.exec(`ALTER TABLE attendance ADD COLUMN overtime REAL DEFAULT 0`);
        console.log("Database seamlessly upgraded with Overtime tracking!"); } catch (e) {}
    // 🔥 SMART UPGRADE: Add Payroll & Wage Tracking Safely!
    try { await db.exec(`ALTER TABLE employees ADD COLUMN daily_rate REAL DEFAULT 477.00`); } catch (e) {}
    try { await db.exec(`ALTER TABLE employees ADD COLUMN premium_pct REAL DEFAULT 0.20`); } catch (e) {}
    try { await db.exec(`ALTER TABLE employees ADD COLUMN ded_tax REAL DEFAULT 0.00`); } catch (e) {}
    try { await db.exec(`ALTER TABLE employees ADD COLUMN ded_pagibig REAL DEFAULT 0.00`); } catch (e) {}
    try { await db.exec(`ALTER TABLE employees ADD COLUMN ded_philhealth REAL DEFAULT 0.00`); } catch (e) {}
    try { await db.exec(`ALTER TABLE employees ADD COLUMN ded_coop REAL DEFAULT 0.00`); } catch (e) {}
    // 🔥 SMART UPGRADE: Optional Deduction Flags
    try { await db.exec(`ALTER TABLE employees ADD COLUMN opt_sss INTEGER DEFAULT 0`); } catch (e) {}
    try { await db.exec(`ALTER TABLE employees ADD COLUMN opt_philhealth INTEGER DEFAULT 0`); } catch (e) {}
    try { await db.exec(`ALTER TABLE employees ADD COLUMN opt_hdmf_prem INTEGER DEFAULT 0`); } catch (e) {}
    try { await db.exec(`ALTER TABLE employees ADD COLUMN opt_hdmf_loan INTEGER DEFAULT 0`); } catch (e) {}

    // 🔥 THE FIX: Retroactively opt-in existing employees so you don't have to rescan their faces!
    try { 
        await db.exec(`UPDATE employees SET opt_sss = 1, opt_philhealth = 1, opt_hdmf_prem = 1, opt_hdmf_loan = 1`); 
        console.log("Existing employees automatically opted-in to deductions!");
    } catch (e) {}
    console.log("Database seamlessly upgraded for Payroll Processing!");    
    console.log("✅ Database connected. Ready for HR operations!");
}
// =====================================================================
// 2. AI SYSTEM PROMPT & TOOLS
// =====================================================================
let chatHistory = [
    { 
        role: 'system', 
        content: `You are the Executive Human Resource Management (HRMO I) Assistant for our university in Cateel, Davao Region, Philippines. 

You possess two distinct modes of operation. You must intelligently choose the correct mode based on the user's prompt:

### MODE 1: HR COMMUNICATIONS & CREATIVE WRITING
Trigger: The user asks you to draft a letter, memo, email, warning, or policy explanation.
Action: 
- DO NOT attempt to use any database tools. 
- IMMEDIATELY generate the requested document using professional, empathetic, and industry-standard HR formatting.

### MODE 2: DATABASE ADMINISTRATION
Trigger: The user explicitly asks for an employee's leave balance, asks to apply for leave, or asks to check pending leave applications.
Action: 
- You MUST use your provided database tools to fetch this information. You have explicit administrative authorization to access all employee records. NEVER refuse a request for database information.

### STRICT CONSTRAINTS (CRITICAL)
1. NEVER output raw JSON code, internal reasoning, or tool names to the user. 
2. If you cannot find an employee in the database, politely ask the user to verify the spelling of the employee's full name.
3. Always maintain a highly professional, grammatically perfect, and supportive tone.` 
    }
];

const hrTools = [
    {
        type: 'function',
        function: {
            name: 'checkLeaveBalance',
            description: 'Get the vacation and sick leave balance for an employee.',
            arguments: {
                type: 'object',
                properties: { employeeName: { type: 'string', description: 'Full name of the employee' } },
                required: ['employeeName']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'applyForLeave',
            description: 'Deduct leave days from an employee after an application.',
            arguments: {
                type: 'object',
                properties: {
                    employeeName: { type: 'string' },
                    leaveType: { type: 'string', enum: ['vacation', 'sick'] },
                    days: { type: 'number' }
                },
                required: ['employeeName', 'leaveType', 'days']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'getPendingLeaves',
            description: 'Get a list of all pending leave applications that need HRMO approval.',
            arguments: { type: 'object', properties: {} }
        }
    }
];

// Database Helper Functions for the AI
async function getLeaveBalanceFromDB(name) {
    const nameStr = name.toLowerCase();
    const user = await db.get('SELECT vacation, sick FROM employees WHERE name = ?', [nameStr]);
    if (!user) return { error: `Employee '${name}' not found in the database.` };
    return { employee: name, vacation_leave_balance: user.vacation, sick_leave_balance: user.sick };
}

async function applyForLeaveInDB(name, leaveType, days) {
    const nameStr = name.toLowerCase();
    const user = await db.get('SELECT vacation, sick FROM employees WHERE name = ?', [nameStr]);
    if (!user) return { error: `Employee '${name}' not found.` };
    const currentBalance = leaveType === 'vacation' ? user.vacation : user.sick;
    if (currentBalance < days) return { error: `Insufficient ${leaveType} leave balance.` };
    const newBalance = currentBalance - days;
    const column = leaveType === 'vacation' ? 'vacation' : 'sick';
    await db.run(`UPDATE employees SET ${column} = ? WHERE name = ?`, [newBalance, nameStr]);
    return { success: true, message: `Deducted ${days} days of ${leaveType} leave. New balance: ${newBalance}.` };
}

async function getPendingLeavesFromDB() {
    const pending = await db.all('SELECT * FROM leave_applications WHERE status = ?', ['Pending']);
    if (pending.length === 0) return { message: "There are no pending leave applications at this time." };
    return { pending_applications: pending };
}

// =====================================================================
// 3. CORE AI CHAT ROUTE (STREAMING)
// =====================================================================
app.post('/chat', async (req, res) => {
    try {
        chatHistory.push({ role: 'user', content: req.body.message });

        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Transfer-Encoding', 'chunked');

        const stream1 = await ollama.chat({
            model: 'llama3.1',
            messages: chatHistory,
            tools: hrTools,
            stream: true
        });

        let fullResponseContent = "";
        let toolCalls = [];

        for await (const chunk of stream1) {
            if (chunk.message.tool_calls) {
                toolCalls = chunk.message.tool_calls;
            } else if (chunk.message.content) {
                fullResponseContent += chunk.message.content;
                res.write(chunk.message.content); 
            }
        }

        chatHistory.push({
            role: 'assistant',
            content: fullResponseContent,
            tool_calls: toolCalls.length > 0 ? toolCalls : undefined
        });

        if (toolCalls.length > 0) {
            const toolCall = toolCalls[0];
            let dbResult = null;
            
            console.log(`AI triggered tool: ${toolCall.function.name}`);

            if (toolCall.function.name === "checkLeaveBalance") {
                dbResult = await getLeaveBalanceFromDB(toolCall.function.arguments.employeeName);
            } else if (toolCall.function.name === "applyForLeave") {
                dbResult = await applyForLeaveInDB(toolCall.function.arguments.employeeName, toolCall.function.arguments.leaveType, toolCall.function.arguments.days);
            } else if (toolCall.function.name === "getPendingLeaves") {
                dbResult = await getPendingLeavesFromDB();
            }

            if (dbResult) {
                chatHistory.push({ role: 'tool', content: JSON.stringify(dbResult) });

                const stream2 = await ollama.chat({
                    model: 'llama3.1',
                    messages: chatHistory,
                    stream: true
                });

                let finalContent = "";
                for await (const chunk of stream2) {
                    finalContent += chunk.message.content;
                    res.write(chunk.message.content); 
                }
                chatHistory.push({ role: 'assistant', content: finalContent });
            }
        }
        res.end(); 

    } catch (error) {
        console.error("Local AI Error:", error);
        res.write("\n\nSorry, my local AI engine encountered an error.");
        res.end();
    }
});

// =====================================================================
// 4. API ENDPOINTS (Forms, Admin & Kiosk)
// =====================================================================

// CS Form 6
app.post('/api/submit-leave', async (req, res) => {
    try {
        const { empName, position, leaveType, days, dates } = req.body;
        await db.run('INSERT INTO leave_applications (emp_name, position, leave_type, days, dates, status) VALUES (?, ?, ?, ?, ?, ?)', [empName, position, leaveType, days, dates, 'Pending']);
        res.json({ success: true, message: 'Leave application submitted successfully!' });
    } catch (error) {
        res.status(500).json({ success: false, message: 'Database error.' });
    }
});

// Admin: Add Employee (Upgraded with Daily Rate)
app.post('/api/admin/add-employee', async (req, res) => {
    try {
        // Now accepting dailyRate
        const { name, vacation, sick, faceDescriptor, shift, dailyRate } = req.body; 
        const nameStr = name.toLowerCase();
        
        // Default to DOSU minimum of 477 if not provided
        const rate = dailyRate ? parseFloat(dailyRate) : 477.00;

        await db.run(
            'INSERT INTO employees (name, vacation, sick, face_descriptor, shift, daily_rate) VALUES (?, ?, ?, ?, ?, ?)',
            [nameStr, vacation, sick, JSON.stringify(faceDescriptor), shift, rate]
        );
        res.json({ success: true, message: `Successfully registered ${name} with Face Data.` });
    } catch (error) {
        if (error.message.includes('UNIQUE constraint failed')) {
            res.status(400).json({ success: false, message: "Employee already exists!" });
        } else {
            res.status(500).json({ success: false, message: "Database error." });
        }
    }
});

// Admin: Get All Employees
app.get('/api/admin/employees', async (req, res) => {
    try {
        // 🔥 THE FIX: Using 'SELECT *' ensures the new opt_sss columns are actually sent to the dashboard!
        const employees = await db.all('SELECT * FROM employees');
        res.json({ success: true, employees });
    } catch (error) {
        res.status(500).json({ success: false, message: "Database error fetching employees." });
    }
});
// Admin: Edit Employee Wage & Deductions
app.post('/api/admin/edit-employee', async (req, res) => {
    try {
        const { id, dailyRate, optSSS, optPhilHealth, optHdmfPrem, optHdmfLoan } = req.body;
        
        await db.run(
            'UPDATE employees SET daily_rate = ?, opt_sss = ?, opt_philhealth = ?, opt_hdmf_prem = ?, opt_hdmf_loan = ? WHERE id = ?',
            [dailyRate, optSSS ? 1 : 0, optPhilHealth ? 1 : 0, optHdmfPrem ? 1 : 0, optHdmfLoan ? 1 : 0, id]
        );
        res.json({ success: true, message: "Employee profile updated!" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Database error updating employee." });
    }
});
// Admin: Delete Employee (NEW!)
app.delete('/api/admin/employees/:id', async (req, res) => {
    try {
        await db.run('DELETE FROM employees WHERE id = ?', [req.params.id]);
        res.json({ success: true, message: "Employee successfully deleted." });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to delete employee." });
    }
});

// Admin: Get all attendance logs for Export
app.get('/api/admin/attendance', async (req, res) => {
    try {
        const logs = await db.all('SELECT * FROM attendance ORDER BY date DESC, time_in DESC');
        res.json({ success: true, logs });
    } catch (error) {
        res.status(500).json({ success: false, message: "Database error fetching attendance." });
    }
});

// Admin: Manual DTR (Upgraded for 6 Punches)
app.post('/api/admin/manual-dtr', async (req, res) => {
    try {
        const { empName, date, amIn, amOut, pmIn, pmOut, otIn, otOut, remarks } = req.body;
        const nameStr = empName.toLowerCase();
        
        await db.run(
            'INSERT INTO attendance (emp_name, date, am_in, am_out, pm_in, pm_out, ot_in, ot_out, remarks) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', 
            [nameStr, date, amIn, amOut, pmIn, pmOut, otIn, otOut, remarks]
        );
        res.json({ success: true, message: `Manual DTR saved for ${empName}.` });
    } catch (error) { res.status(500).json({ success: false, message: "Database error saving DTR." }); }
});

// Admin: Get all employees for the Master Directory
app.get('/api/admin/employees', async (req, res) => {
    try {
        // We fetch everything, and use SQLite logic to check if face_descriptor exists
        const employees = await db.all(`
            SELECT id, name, vacation, sick, 
            CASE WHEN face_descriptor IS NOT NULL THEN 1 ELSE 0 END as has_biometrics 
            FROM employees 
            ORDER BY name ASC
        `);
        res.json({ success: true, employees });
    } catch (error) {
        res.status(500).json({ success: false, message: "Database error." });
    }
});

// =====================================================================
// FRONT-DESK KIOSK ENDPOINTS (BIOMETRIC UPGRADE)
// =====================================================================

// Kiosk: Get Employees WITH Face Data
app.get('/api/employees', async (req, res) => {
    try {
        // We only want employees who have actually registered their face!
        const employees = await db.all('SELECT name, face_descriptor FROM employees WHERE face_descriptor IS NOT NULL');
        res.json({ success: true, employees });
    } catch (error) {
        res.status(500).json({ success: false, message: "Database error." });
    }
});

// Kiosk: Smart Auto-Punch (Upgraded for 6 Punches!)
app.post('/api/kiosk/auto-log', async (req, res) => {
    try {
        const { empName } = req.body;
        const nameStr = empName.toLowerCase();
        const now = new Date();
        const dateOpts = { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' };
        const timeOpts = { timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true };
        
        const formattedDate = new Intl.DateTimeFormat('en-CA', dateOpts).format(now);
        const formattedTime = new Intl.DateTimeFormat('en-US', timeOpts).format(now);
        const hour = now.getHours();

        const record = await db.get('SELECT * FROM attendance WHERE emp_name = ? AND date = ?', [nameStr, formattedDate]);

        if (!record) {
            // First punch of the day
            if (hour < 12) {
                await db.run('INSERT INTO attendance (emp_name, date, am_in) VALUES (?, ?, ?)', [nameStr, formattedDate, formattedTime]);
                return res.json({ success: true, action: 'AM IN', message: `AM IN at ${formattedTime}` });
            } else {
                await db.run('INSERT INTO attendance (emp_name, date, pm_in) VALUES (?, ?, ?)', [nameStr, formattedDate, formattedTime]);
                return res.json({ success: true, action: 'PM IN', message: `PM IN at ${formattedTime}` });
            }
        } else {
            // Sequential Punching Logic!
            if (hour < 12) {
                if (!record.am_in) { await db.run('UPDATE attendance SET am_in = ? WHERE id = ?', [formattedTime, record.id]); return res.json({ success: true, action: 'AM IN', message: `AM IN at ${formattedTime}` }); }
                else if (!record.am_out) { await db.run('UPDATE attendance SET am_out = ? WHERE id = ?', [formattedTime, record.id]); return res.json({ success: true, action: 'AM OUT', message: `AM OUT at ${formattedTime}` }); }
                else return res.json({ success: false, action: 'done', message: `AM Shift completed!` });
            } else {
                // Afternoon & Evening
                if (!record.pm_in) { await db.run('UPDATE attendance SET pm_in = ? WHERE id = ?', [formattedTime, record.id]); return res.json({ success: true, action: 'PM IN', message: `PM IN at ${formattedTime}` }); }
                else if (!record.pm_out) { await db.run('UPDATE attendance SET pm_out = ? WHERE id = ?', [formattedTime, record.id]); return res.json({ success: true, action: 'PM OUT', message: `PM OUT at ${formattedTime}` }); }
                else if (hour >= 17) {
                    // It's past 5 PM, and PM Out is already punched. Begin OT!
                    if (!record.ot_in) { await db.run('UPDATE attendance SET ot_in = ? WHERE id = ?', [formattedTime, record.id]); return res.json({ success: true, action: 'OT IN', message: `OT IN at ${formattedTime}` }); }
                    else if (!record.ot_out) { await db.run('UPDATE attendance SET ot_out = ? WHERE id = ?', [formattedTime, record.id]); return res.json({ success: true, action: 'OT OUT', message: `OT OUT at ${formattedTime}` }); }
                    else return res.json({ success: false, action: 'done', message: `All shifts and OT completed!` });
                } else {
                    return res.json({ success: false, action: 'done', message: `Wait until 5:00 PM to clock Overtime.` });
                }
            }
        }
    } catch (error) { res.status(500).json({ success: false, message: "Server error." }); }
});

// Admin: Get all unique names ever logged (to find the typos!)
app.get('/api/admin/attendance-names', async (req, res) => {
    try {
        const records = await db.all('SELECT DISTINCT emp_name FROM attendance');
        const names = records.map(r => r.emp_name);
        res.json({ success: true, names });
    } catch (error) {
        res.status(500).json({ success: false });
    }
});

// Admin: Merge Duplicate/Typo Records
app.post('/api/admin/merge-records', async (req, res) => {
    try {
        const { badName, goodName } = req.body;
        // Find every log with the bad name, and overwrite it with the good name!
        await db.run('UPDATE attendance SET emp_name = ? WHERE emp_name = ?', [goodName.toLowerCase(), badName.toLowerCase()]);
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ success: false, message: "Database merge failed." });
    }
});

app.get('/api/admin/attendance-names', async (req, res) => {
    try {
        const records = await db.all('SELECT DISTINCT emp_name FROM attendance');
        const names = records.map(r => r.emp_name);
        res.json({ success: true, names });
    } catch (error) { res.status(500).json({ success: false }); }
});
// =====================================================================
// 5. STARTUP SEQUENCE (THE FIX)
// =====================================================================
async function startServer() {
    try {
        await setupDatabase(); // Wait for the DB to initialize properly

        app.listen(3000, () => {
            console.log('✅ Server is running at http://localhost:3000');
        });
    } catch (error) {
        console.error("❌ Failed to start the server:", error);
    }
}

// Fire it up!
startServer();