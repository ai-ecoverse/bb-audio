console.log(`\u001b[31m${process.env.BB_SERVER_URL}\u001b[0m ${JSON.stringify(process.argv.slice(2))}`);
process.exitCode = 3;
