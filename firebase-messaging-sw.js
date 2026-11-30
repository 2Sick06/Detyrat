importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js','https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');
firebase.initializeApp({apiKey:"AIzaSyDXwVN9dElPkr46qRqEYcPp3204hDL0mNw",authDomain:"mng-a-zh.firebaseapp.com",projectId:"mng-a-zh",storageBucket:"mng-a-zh.firebasestorage.app",messagingSenderId:"274697269065",appId:"1:274697269065:web:0283d54f0a4f8bcb837498"});
const messaging=firebase.messaging();
messaging.onBackgroundMessage(p=>{
  const d=p.data||{};
  self.registration.showNotification(d.title||'Detyrat',{body:d.body||'',icon:'icon.png'});
});
self.addEventListener('notificationclick',e=>{e.notification.close();e.waitUntil(clients.openWindow('./'))});
